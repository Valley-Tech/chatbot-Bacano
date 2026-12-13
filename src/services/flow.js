import messageHandler from '../services/messageHandler.js';
import negocio from '../config/negocio.js';
import { esDomicilio, valorDomicilio, entregaTexto } from './datosFlow.js';

// Flow de PEDIDO: mismas pantallas que SamuelitoBot (DETAILS → SUMMARY → SUCCESS).
const SCREEN_RESPONSES = {
  SUMMARY: {
    screen: "SUMMARY",
    data: {},
  },
  SUCCESS: {
    screen: "SUCCESS",
    data: {},
  },
};

const cop = (n) => `$${Number(n || 0).toLocaleString('es-CO')}`;

export const getNextScreen = async (decryptedBody, productos, total, pedidoStr, numero) => {
  const { screen, data, version, action, flow_token } = decryptedBody;
  // handle health check request
  if (action === "ping") {
    return {
      data: {
        status: "active",
      },
    };
  }

  // handle error notification
  if (data?.error) {
    console.warn("Received client error:", data);
    return {
      data: {
        acknowledged: true,
      },
    };
  }

  if (action === "data_exchange") {
    let result;
    switch (screen) {
      case "DETAILS": {
        // v1.3: observaciones del chat ("Sin cebolla") que no estén en Recomendaciones, y lo que alcanzó a
        // llenar (por si no confirma el resumen: el pedido sin formulario usa esos datos).
        if (numero && data) Object.assign(data, messageHandler.conObservaciones(numero, data));
        if (numero) messageHandler.flowParcial(numero, data);
        // El domicilio se suma solo si el cliente eligió "Pedir a domicilio" (address = "domicilio").
        const conDomicilio = esDomicilio(data);
        const totalFinal = (Number(total) || 0) + valorDomicilio(data);
        const lineas = [
          `Nombre:    ${data.name}\n`,
          `Pedido: \n${pedidoStr}\n`,
          `Total: ${cop(totalFinal)}${conDomicilio && negocio.domicilio ? ` (Domicilio: ${cop(negocio.domicilio)})` : ''}\n`,
          `Entrega:    ${entregaTexto(data)}\n`,
          `Celular de contacto:    ${data.phone}\n`,
          `Medio de pago:    ${data.pago}`,
          ...(data.recomendacion ? [`\nRecomendaciones:    ${data.recomendacion}`] : []),
        ];
        result = {
          ...SCREEN_RESPONSES.SUMMARY,
          data: {
            details: lineas.join('\n'),
            ...data,
            screen
          },
        };
        break;
      }
      case "SUMMARY":
        // v1.3: aunque el cliente borre Recomendaciones en el Flow, sus observaciones del chat llegan a
        // la cocina (comanda de Loggro), a Sheets y al aviso del pedido.
        if (numero && data) Object.assign(data, messageHandler.conObservaciones(numero, data));
        // v1.3: si el pedido ya se envió con los datos del chat, no se repite la comanda ni Sheets.
        if (!(numero && messageHandler.flowTardio(numero))) {
          messageHandler.completeHiring(pedidoStr, data, numero);
          messageHandler.completeOrder(productos, data);
          messageHandler.pedidoEnviado(numero, data); // v3.5: fin de los recordatorios; habilita adicionales
        }
        result = {
          ...SCREEN_RESPONSES.SUCCESS,
          data: {
            extension_message_response: {
              params: {
                flow_token,
              },
            },
          },
        };
        break;
      default:
          break;
    }
    if (result) return result;
  }

  console.error("Unhandled request body:", decryptedBody);
  throw new Error(
    "Unhandled endpoint request. Make sure you handle the request action & screen logged above."
  );
};
