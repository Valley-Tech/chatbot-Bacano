import whatsappService from './whatsappService.js';
import appendToSheet from './googleSheetsService.js';
import geminiService, { AI_UNAVAILABLE } from './geminiService.js';
import { enviarPedidoALoggro } from './loggroService.js';
import { logAxiosError } from './printDetailError.js';
import { reportarFalla } from './reportarFallas.js';
import { marcarAusencia } from './escribiendo.js';
import { esDomicilio, valorDomicilio, entregaTexto } from './datosFlow.js';
import { downloadImageFromMeta } from './httpRequest/sendToWhatsApp.js';
import { uploadToPublicStorage } from './awsS3Service.js';
import { sesion, tokenFlow, nuevoPedido, obtenerSesion } from './sesiones.js';
import { separarSaludo, esCortesia, esCancelar, esPreguntaGeneral, turnoActual, dentroDeHorario, esPeticionDeProducto } from './conversacion.js';
import { buscarPlatos, enviarTarjetas, hablaDePlatos, textoSinFoto } from './busquedaPlatos.js';
import { product_names, CATALOGOS, areaPorId, grupoPorId, precios, nombrePorId, LOGGRO_LOCATION_STOCK } from '../data/catalogo.js';
import config from '../config/env.js';
import negocio from '../config/negocio.js';
import { datosDe, recordar, olvidar, usarNombres } from './memoria.js';
import { datosEnTexto, telefonoLocal, nombreLimpio, PAGOS, direccionEnTexto, celularEnTexto } from './datosCliente.js';
import { searchProducts } from './crmAdapter.js';
import { observacionesEnTexto, sinObservaciones, productosEnTexto, resolverPedazo, esCompra, tieneConector, fraseEleccion, respuestaDuplicado, esConfirmacion, esperarConfirmacion } from './pedidoTexto.js';
import { pideCarta, pideMenu, pideWeb, temaDelMenu } from './menuYCartas.js';
import { esPreguntaDeServicio, respuestaServicio } from './horaColombia.js';
import { fotoEnCatalogo } from './fotosCatalogo.js';

// v1.1: la memoria muestra los productos por su nombre ("[Bot mostró el producto: Quesabirria]").
usarNombres((id) => nombrePorId[id] ?? id);
const TEXTO_PAGO = { Efectivo: 'en efectivo', Transferencia: 'por transferencia' };

/**
 * BacanoBot · Bacano (comida mexicana, salchipapas, heladería y bebidas).
 *
 * Misma lógica de SamuelitoBot y BlackStationBot (v3.6):
 *  · Saludo → bienvenida UNA vez por turno (HORA_APERTURA → HORA_CIERRE) + botón Pedir.
 *  · "quiero 2 tacos", "¿qué hamburguesas tienen?" → búsqueda con la IA del CRM → tarjeta
 *    (1 producto) o carrusel (2 a 10) con productos del catálogo de Meta.
 *  · "Pedir" → menú con las 3 cartas (Comidas, Heladería y botanas, Bebidas); cada carta es
 *    un catálogo multiproducto con UNA tarjeta por grupo de variantes (el sabor o el tamaño
 *    se elige dentro del producto).
 *  · Carrito → "¿Está todo bien?" (Confirmar / Agregar más / Cambiar) → Flow de datos de
 *    entrega y pago → Efectivo o Transferencia (comprobante) → aviso a los números del
 *    negocio (plantilla), Google Sheets y comanda en Loggro. Recordatorios y adicionales.
 *  · Estado por cliente (sesiones.js); cada Flow lleva un flow_token con el número.
 *  · v1.1 (= v3.9/v3.9.1 de Samuelito y BlackStation): memoria del turno para la IA, pago y
 *    entrega escritos en el chat ("📝 Anoté: …"), "¿y el valor?", Flow precargado y textos cortos.
 *  · v1.3 (= BlackStationBot v3.11–v3.14 y SamuelitoBot v3.10–v3.12): pedido escrito sin carrito,
 *    "¿domicilio o recoger?" y observaciones antes del total, plato repetido, pedido sin formulario,
 *    confirmación por texto ("confirmo"), la lista de cartas una vez por turno y "Agregar más" sin la lista.
 */

// Plantillas de aviso al negocio (créalas en la WABA de Bacano con las mismas 6 variables
// que las de Samuelito/La Estación: nombre, celular, entrega, pedido, medio de pago, total).
const PLANTILLA_PEDIDO = process.env.PLANTILLA_PEDIDO || 'nuevo_pedido';
const PLANTILLA_COMPROBANTE = process.env.PLANTILLA_COMPROBANTE || 'comprobante_pago';

function isWithinBusinessHours() {
  // Hora de Colombia; soporta horarios que pasan la medianoche. Ver conversacion.js.
  return dentroDeHorario();
}

const cop = (n) => `$${Number(n || 0).toLocaleString('es-CO')}`;

// Botones del paso "confirmar pedido" (máx. 20 caracteres por botón).
const BOTONES_CONFIRMAR = [
  { type: 'reply', reply: { id: 'ped_ok', title: 'Confirmar pedido ✅' } },
  { type: 'reply', reply: { id: 'ped_mas', title: 'Agregar más ➕' } },
  { type: 'reply', reply: { id: 'ped_cambiar', title: 'Cambiar pedido ✏️' } },
];

// v1.3 (como BlackStationBot v3.11–v3.14): "¿domicilio o recoger?", "¿alguna observación?" (solo "Sin
// observaciones": el "Agregar más" distraía), datos por el chat cuando no llenan el formulario y
// "¿es la misma u otra más?" (máx. 3 botones, 20 caracteres).
const BOTONES_ENTREGA = [
  { type: 'reply', reply: { id: 'ent_dom', title: 'Domicilio 🛵' } },
  { type: 'reply', reply: { id: 'ent_rec', title: 'Recoger 🏠' } },
  { type: 'reply', reply: { id: 'ped_mas', title: 'Agregar más ➕' } },
];
const BOTONES_OBS = [
  { type: 'reply', reply: { id: 'obs_no', title: 'Sin observaciones ✅' } },
];
const BOTONES_PAGO = [
  { type: 'reply', reply: { id: 'pg_ef', title: 'Efectivo 💵' } },
  { type: 'reply', reply: { id: 'pg_tr', title: 'Transferencia 🏦' } },
];
const PAGO_POR_BOTON = { pg_ef: 'Efectivo', pg_tr: 'Transferencia' };
const BOTONES_SIN_FLOW = [
  { type: 'reply', reply: { id: 'sf_ok', title: 'Enviar así ✅' } },
  { type: 'reply', reply: { id: 'sf_form', title: 'Llenar formulario 📝' } },
];
const autoEnvios = new Map(); // envío automático tras el último recordatorio (uno por cliente)
const SIN_PEDIDO = 'No encontré un pedido pendiente 🤔. Escríbeme qué quieres pedir o toca *Pedir* 😊';

// Recordatorios del pedido pendiente (un temporizador por cliente).
const temporizadores = new Map();

/** Texto sin tildes y en minúsculas, para comparar palabras. */
const normalizar = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

const paymentRowMap = {};         // número → fecha y hora de la fila del pedido en Sheets
const userOrderDataMap = {};      // número → datos del pedido (para avisos y comprobante)

// Cartas por palabra clave ("quiero ver las bebidas", "tienen helados"…).
const PALABRAS_CARTA = [
  [/\b(bebidas?|tomar|beber|jugos?|frapp?es?|smoothies?|micheladas?|sodas?|gaseosas?|coca ?cola|aguas?|raspados?|ginger)\b/, 'bebidas'],
  [/\b(helados?|heladeria|postres?|brownie|banana split|chamoyada|helamoyado|malteadas?|nevados?|botanas?|gomitas?|copa)\b/, 'heladeria'],
  [/\b(comidas?|tacos?|burritos?|quesabirrias?|birria|birriamen|nachos|dorilocos?|tortas?|salchipapas?|hamburguesas?|burgers?|asados?|picadas?|carne asada|pechugas?|punta gorda|lomo|mexican[ao]s?)\b/, 'comidas'],
];

class MessageHandler {

  constructor() {
    this.assistandState = {};
  }

  async handleIncomingMessage(message, senderInfo, screen, datosPedido, pedidoStr) {
    try {
      const from = message.from;
      this.tocarSeguimiento(from);
      // Botones del pedido (confirmar, agregar, adicional…) y respuestas del Flow: a cualquier hora,
      // para no dejar a medias un pedido que empezó antes del cierre.
      const boton = message?.interactive?.button_reply?.id ?? message?.interactive?.list_reply?.id;
      if (!isWithinBusinessHours() && message?.type === 'interactive') {
        if (message.interactive.type === 'nfm_reply') {
          await this.respFlow(from, screen, datosPedido, pedidoStr);
          await whatsappService.markAsRead(message.id);
          return;
        }
        if (/^(ped_|cart_|ad_|ent_|obs_|pg_|sf_|dup_)/.test(boton ?? '')) return this.handleMenuOption(from, boton);
      }
      if (isWithinBusinessHours() || message?.from === "573161763710") {
        if (message?.type === 'text') {
          // Saludo una vez por turno, cortesías, búsqueda de platos con IA y seguimiento del pedido.
          await this.atenderTexto(from, message, senderInfo);

        } else if (message?.type === 'interactive') {
          if (message?.interactive.type === 'nfm_reply') {
            await this.respFlow(from, screen, datosPedido, pedidoStr);
            await whatsappService.markAsRead(message.id);
          }
          else {
            // Botones (button_reply) y listas (list_reply: menú de cartas).
            await this.handleMenuOption(from, boton);
            await whatsappService.markAsRead(message.id);
          }
        } else if (message?.type === 'image' && sesion(from).esperandoComprobante) {
          await this.recibirComprobante(message);
        }
      } else {
        // v1.5: fuera del horario la respuesta es el mensaje de ausencia: "escribiendo…" máx. 3 s.
        marcarAusencia(from);
        // v1.2: fuera de horario también: "¿hay servicio?" con la hora real, y "menú" / "carta".
        if (message?.type === 'text') {
          const texto = String(message.text?.body ?? '').trim();
          const resto = separarSaludo(texto).resto || texto;
          if (esPreguntaDeServicio(resto)) {
            sesion(from).avisoCerradoAt = Date.now();
            await whatsappService.sendMessage(from, respuestaServicio(), message.id);
            await whatsappService.markAsRead(message.id);
            return;
          }
          if (await this.atenderMenuOCarta(from, resto)) { await whatsappService.markAsRead(message.id); return; }
        }
        // Pedido de las últimas 3 h ("¿se demora?" después del cierre): lo atiende la IA, no el aviso de horario.
        const pedido = obtenerSesion(from)?.pedido;
        if (message?.type === 'text' && pedido?.enviadoAt && Date.now() - pedido.enviadoAt < 3 * 3600 * 1000) {
          // v1.1: "¿y el valor?", "¿a qué cuenta?" sobre ese pedido → respuesta directa; lo demás, la IA (con memoria).
          const anotados = datosEnTexto(message.text.body);
          if (Object.keys(anotados).length) recordar(from, anotados);
          if (await this.responderSobrePedido(from, message.text.body, anotados)) { await whatsappService.markAsRead(message.id); return; }
          await this.handleAssistandFlow(from, message.text.body, { botones: false });
          await whatsappService.markAsRead(message.id);
          return;
        }
        const incomingMessage = message?.type === 'text' ? message.text.body.toLowerCase().trim() : '';
        if (message?.type === 'text' && this.isQuestion(incomingMessage)) {
          this.assistandState[from] = { step: 'question' };
          await this.handleAssistand(from, incomingMessage);
        } else if (message?.type === 'text' && incomingMessage === 'ayuda') {
          await this.helpMenu(from);
        } else if (message?.type === 'text' && incomingMessage === 'carta') {
          await this.sendMedia(from);
        } else if (message?.type === 'text' && (incomingMessage.includes('menu') || incomingMessage.includes('menú'))) {
          await this.catalogo(from);
        } else if (message?.type === 'text' && (incomingMessage === 'ubicacion' || incomingMessage === 'ubicación')) {
          await this.sendLocation(from);
        } else if (message?.type === 'text' && incomingMessage === 'asesor') {
          await this.sendContact(from);
        } else if (message?.type === 'image' && sesion(from).esperandoComprobante) {
          await this.recibirComprobante(message);
        } else {
          const s = sesion(from);
          if (s.avisoCerradoAt && Date.now() - s.avisoCerradoAt < 2 * 3600 * 1000) {
            // Ya le dijimos que estamos cerrados: respuesta corta en vez de repetir todo.
            await whatsappService.sendMessage(from, `🌙 Ahora estamos cerrados. Te atendemos ${negocio.horarioTexto()} 😊`);
            return;
          }
          s.avisoCerradoAt = Date.now();
          const name = this.firstName(senderInfo);
          const msg = `¡Hola ${name}! 😊\nNuestro horario de atención es ${negocio.horarioTexto()}\nSi quieres conocer la carta escribe *menú*, o si prefieres hablar con la IA🤖 haz tu pregunta con el signo ❓\n\n¡Gracias por escribirnos! 😊`;
          await whatsappService.sendMessage(from, msg, message.id);
          return;
        }
      }
    } catch (error) {
      logAxiosError('Error', error);
      throw error;
    }
  }

  /** Saludo por PALABRAS (no por pedazos de texto: "hi" está dentro de "chicharrón"). */
  isGreeting(message) {
    const t = normalizar(message);
    return /^(hola|holi|hello|hi|hl|buenas|buen dia|buenos dias|buenas tardes|buenas noches|saludos|que mas|como estas)\b/.test(t)
      || /\b(hola|buenas tardes|buenas noches|buenos dias)\b/.test(t) && t.split(/\s+/).length <= 4;
  }

  isOrder(message) {
    const lower = message.toLowerCase();
    return (
      lower.includes('pedir') ||
      lower.includes('ordenar') ||
      lower.includes('comprar')
    );
  }

  isQuestion(message) {
    const lower = message.toLowerCase();
    return (
      lower.includes('que') ||
      lower.includes('qué') ||
      lower.includes('quien') ||
      lower.includes('quién') ||
      lower.includes('cual') ||
      lower.includes('cuál') ||
      lower.includes('cuando') ||
      lower.includes('cuándo') ||
      lower.includes('porque') ||
      lower.includes('por que') ||
      lower.includes('porqué') ||
      lower.includes('por qué') ||
      lower.includes('para que') ||
      lower.includes('para qué') ||
      lower.includes('donde') ||
      lower.includes('dónde') ||
      lower.includes('como') ||
      lower.includes('cómo') ||
      lower.includes('cuanto') ||
      lower.includes('cuánto') ||
      lower.includes('pregunta') ||
      lower.includes('¿') ||
      lower.includes('?')
    );
  }

  /** Carta que corresponde a lo que escribió el cliente (o null). */
  cartaPorTexto(message) {
    const t = normalizar(message);
    for (const [re, key] of PALABRAS_CARTA) if (re.test(t)) return key;
    return null;
  }

  getSenderName(senderInfo) {
    return senderInfo?.profile?.name || senderInfo?.profile?.username || "Cliente";
  }

  firstName(senderInfo) {
    // v1.1: "✨Josse✨" → "Josse" (antes salía "¡Hola 👋 !" con nombres que empiezan con emoji).
    const limpio = nombreLimpio(this.getSenderName(senderInfo));
    return (limpio || this.getSenderName(senderInfo).replace(/^[~@]+/, '')).match(/^([\p{L}\p{N}_]+)/u)?.[1] || '';
  }

  async sendWelcomeMessage(to, messageId, senderInfo) {
    try {
      const name = this.firstName(senderInfo);
      // v1.1: sin "Escribe *ayuda* si la necesitas" (como en BlackStation); *ayuda* sigue funcionando.
      const welcomeMessage = `¡Hola 👋 ${name}!\nBienvenid@ a ${negocio.bienvenida}\n\n¿En qué te puedo ayudar? 😊`;
      await whatsappService.sendMessage(to, welcomeMessage, messageId);
    } catch (error) {
      logAxiosError('sendWelcomeMessage', error);
    }
  }

  async sendWelcomeMenu(to) {
    await whatsappService.sendInteractiveButtons(to, 'Elige una opción', [
      { type: 'reply', reply: { id: 'option_1', title: 'Pedir 🛒' } },
      // { type: 'reply', reply: { id: 'option_4', title: 'Ubicación 📍' } },
      { type: 'reply', reply: { id: 'option_3', title: 'Preguntar 🤖' } },
    ]);
  }

  /** Después de la comida: "¿Deseas bebida o postre?". */
  async botonSi(to) {
    await whatsappService.sendInteractiveButtons(to, '¿Deseas bebida🍹 o postre? 🍨', [
      { type: 'reply', reply: { id: 'cat:bebidas', title: 'Bebidas 🍹' } },
      { type: 'reply', reply: { id: 'cat:heladeria', title: 'Heladería 🍨' } },
    ]); // v1.3: sin "Ver otra carta" (la lista de cartas sale una vez por turno)
  }

  async menuPedido(to, textos = {}) {
    const action = {
      name: "flow",
      parameters: {
        "flow_message_version": "3",
        "flow_id": config.FLOW_ID_PEDIDO,
        "flow_token": tokenFlow('pedido', to),
        "flow_cta": "Pedido"
      },
    }
    // v1.4: sin el Flow de pedido (USAR_FLOW_PEDIDO=false), los datos se piden por el chat y el pedido sale.
    if (!config.USAR_FLOW_PEDIDO) {
      const p = sesion(to).pedido;
      if (this.pedidoPendiente(to) && p.estado === 'confirmar') p.estado = 'datos';
      return this.completarSinFlow(to);
    }
    if (!config.FLOW_ID_PEDIDO) return this.flowSinConfigurar(to);
    // v1.1: el Flow se abre con lo que el cliente ya dijo (nombre, teléfono, entrega, pago, dirección).
    if (config.FLOW_PRECARGA) {
      action.parameters.flow_action = 'navigate';
      action.parameters.flow_action_payload = { screen: 'DETAILS', data: { init_values: this.valoresFlowPedido(to) } };
    }
    return await whatsappService.sendFlow(to, action, textos);
  }

  /**
   * v1.1: valores iniciales del Flow de pedido. Las claves son los "name" de los campos del Flow de
   * Bacano: name, phone, address ("domicilio" | "restaurante"), pago ("Efectivo" | "Transferencia")
   * y recomendacion (ahí va la dirección que escribió en el chat). Solo van los que se conocen;
   * el cliente los puede cambiar antes de enviar.
   */
  valoresFlowPedido(to) {
    const d = datosDe(to);
    const v = {};
    if (d.nombre) v.name = d.nombre;
    const tel = this.celularDe(to);
    if (tel) v.phone = tel;
    if (d.entrega === 'domicilio' || d.entrega === 'restaurante') v.address = d.entrega;
    if (PAGOS.includes(d.pago)) v.pago = d.pago;
    // v1.3: las observaciones para la cocina ("Sin cebolla · Poca salsa") van en Recomendaciones,
    // junto con la dirección si la escribió en el chat.
    const rec = [this.observaciones(to).join(' · '), d.direccion && d.entrega !== 'restaurante' ? `Dirección: ${d.direccion}` : ''].filter(Boolean).join(' · ');
    if (rec) v.recomendacion = rec.slice(0, 300);
    return v;
  }

  /** Sin FLOW_ID_PEDIDO en Railway, Meta rechaza el Flow (#131009): se avisa en vez de mandarlo roto. */
  async flowSinConfigurar(to) {
    console.error('[flows] FLOW_ID_PEDIDO vacío: configura el Flow de pedido en Railway.');
    reportarFalla(new Error('FLOW_ID_PEDIDO vacío en Railway: no se puede enviar el Flow de pedido'), { to, level: 'error', step: 'enviar el Flow de pedido' });
    await whatsappService.sendMessage(to, 'Tuvimos un problema para abrir el formulario del pedido 😔. Escribe *asesor* y una persona toma tu pedido ya mismo.');
    return null;
  }

  // ---------------------------------------------------------------------------
  //  Cartas y catálogos multiproducto
  // ---------------------------------------------------------------------------

  /** "Pedir": menú con las cartas (lista de WhatsApp). */
  async menuCartas(to, { soloBebidasYPostres = false } = {}) {
    const comida = {
      title: 'Comidas Rápidas🌮🍔',
      rows: [
        { id: 'cat:comidas', title: 'Tacos, Burritos y más', description: 'Tacos, burritos, salchipapas, hamburguesas y picadas' },
      ],
    };
    const postresYBebidas = [
      { title: 'Heladería y bebidas', rows: [
        { id: 'cat:heladeria', title: 'Heladería 🍨', description: 'Helados, banana split, malteadas' },
        { id: 'cat:bebidas', title: 'Bebidas 🍹🥤', description: 'Jugos, frappés, smoothies y micheladas' },
      ] },
    ];
    await whatsappService.sendListMessage(to, {
      header: soloBebidasYPostres ? 'Bebidas y postres' : '¿Qué se te antoja hoy? 😋',
      body: soloBebidasYPostres ? 'Elige qué quieres agregar a tu pedido 👇' : 'Aquí👇 puedes ver nuestras cartas',
      footer: negocio.nombre,
      button: 'Ver cartas',
      sections: soloBebidasYPostres ? postresYBebidas : [comida, ...postresYBebidas],
    });
  }

  /** Catálogo multiproducto (product_list) armado con los nombres de product_names. */
  async menuCarta(to, key, { header } = {}) {
    const carta = CATALOGOS[key];
    if (!carta) return false;
    if (!config.CATALOG_ID) {
      console.error('[catalogo] CATALOG_ID vacío: configura el ID del catálogo de Meta en Railway.');
      await whatsappService.sendMessage(to, 'Nuestro catálogo se está actualizando 🙈. Escribe *carta* para recibir el menú o *asesor* para pedir con una persona.');
      return false;
    }
    // Con variantes en Meta (VARIANTES_META=true) va un solo producto por grupo (p. ej. "Hamburguesas"):
    // el sabor o el tamaño se elige dentro del producto. Representante: la variante más económica
    // (WhatsApp muestra su precio en la lista).
    const unoPorGrupo = (nombres) => {
      if (!config.VARIANTES_META) return nombres;
      const elegido = new Map(); // grupo → nombre
      for (const n of nombres) {
        const g = grupoPorId[product_names[n]];
        if (g && (!elegido.has(g) || (precios[n] ?? 0) < (precios[elegido.get(g)] ?? 0))) elegido.set(g, n);
      }
      const usados = new Set();
      return nombres.flatMap((n) => {
        const g = grupoPorId[product_names[n]];
        if (!g) return [n];
        if (usados.has(g)) return [];
        usados.add(g);
        return [elegido.get(g)];
      });
    };
    let total = 0;
    const sections = carta.sections
      .map((s) => ({
        title: s.title.slice(0, 24),
        product_items: unoPorGrupo(s.productos)
          .map((nombre) => product_names[nombre])
          .filter(Boolean)
          .map((id) => ({ product_retailer_id: id })),
      }))
      .filter((s) => s.product_items.length)
      // Meta: máx. 30 productos y 10 secciones por mensaje.
      .map((s) => { const cabe = Math.max(0, 30 - total); const items = s.product_items.slice(0, cabe); total += items.length; return { ...s, product_items: items }; })
      .filter((s) => s.product_items.length)
      .slice(0, 10);
    if (total === 30) console.warn(`[catalogo] la carta "${key}" tiene más de 30 productos: se muestran los primeros 30 (activa VARIANTES_META o divide la carta).`);
    const template = {
      type: "product_list",
      header: { type: "text", text: header ?? carta.header },
      // v1.1: texto corto (Meta exige un texto en la lista de productos; antes: "Agrega lo que quieras al
      // carrito 🛒 y envía tu pedido. En cada producto eliges el sabor o el tamaño.").
      body: { text: 'Elige y agrega al carrito 🛒' },
      footer: { text: carta.marca },
      action: { catalog_id: config.CATALOG_ID, sections },
    };
    await whatsappService.sendMenu(to, template);
    return true;
  }

  /** "menu": plantilla con botón de catálogo si existe; si no, el menú de cartas. */
  async catalogo(to) {
    if (!config.CATALOG_TEMPLATE) return this.menuCartas(to);
    const template = {
      name: config.CATALOG_TEMPLATE,
      language: { code: config.CATALOG_TEMPLATE_LANG },
      components: [{ type: "button", sub_type: "CATALOG", index: 0 }],
    };
    const enviado = await whatsappService.sendCatalogo(to, template);
    if (!enviado) return this.menuCartas(to); // v1.2: plantilla rechazada → lista de cartas
    return enviado;
  }

  /**
   * v1.2 · "menú" y "carta" (ver services/menuYCartas.js). Devuelve true si lo atendió.
   *   carta → el PDF (CARTA_URL); sin PDF → la carta del catálogo que nombró o la lista de cartas.
   *   menú de un plato ("tacos") → carrusel solo de ese plato (si alguno no tiene foto, la carta);
   *   menú de una carta ("bebidas") → esa carta; menú sin tema → catálogo de WhatsApp o lista de cartas;
   *   "en la página web" / "el link" → MENU_WEB_URL (si está configurada).
   */
  async atenderMenuOCarta(from, t) {
    const carta = pideCarta(t);
    if (!carta && !pideMenu(t)) return false;
    const tema = temaDelMenu(t);
    if (pideWeb(t) && config.MENU_WEB_URL) {
      await whatsappService.sendMessage(from, `Aquí tienes nuestro menú en la página web 👇\n${config.MENU_WEB_URL}`);
      return true;
    }
    const key = tema ? this.cartaPorTexto(tema) : null;
    if (carta) {
      if (negocio.carta.url) { await this.sendMedia(from); return true; }
      if (key) { await this.handleMenuOption(from, `cat:${key}`); return true; }
      await this.menuPrincipal(from); // v1.3: la lista completa una vez por turno
      return true;
    }
    if (tema && hablaDePlatos(tema)) {
      const { tarjetas } = await buscarPlatos(from, tema);
      const conFoto = tarjetas.length > 0 && tarjetas.every((x) => fotoEnCatalogo(x.id));
      if (conFoto && tarjetas.length <= 10) { await enviarTarjetas(from, tarjetas, tema); return true; }
    }
    if (key) { await this.handleMenuOption(from, `cat:${key}`); return true; }
    await this.catalogo(from);
    return true;
  }

  async handleMenuOption(to, option) {
    let response;
    // Confirmar / agregar / cambiar el pedido y adicionales.
    switch (option) {
      case 'ped_ok': return this.confirmarPedido(to);
      case 'ped_mas': return this.prepararCarrito(to, 'agregar');
      case 'ped_cambiar': return this.prepararCarrito(to, 'reemplazar');
      case 'ped_seguir': { // v1.3: "Seguir con mi pedido" (desde "¿Qué más quieres agregar?")
        const s = sesion(to);
        if (!this.pedidoPendiente(to)) return whatsappService.sendMessage(to, SIN_PEDIDO);
        s.modoCarrito = null;
        if (s.pedido) s.pedido.ultimoRecordatorioAt = 0;
        return s.pedido?.estado === 'confirmar' ? this.pedirConfirmacion(to) : this.recordarPedido(to);
      }
      case 'cart_sumar': return this.usarCarritoNuevo(to, 'agregar');
      case 'cart_reemplazar': return this.usarCarritoNuevo(to, 'reemplazar');
      case 'ad_si': return this.procesarAdicional(to);
      case 'ad_no': return this.usarCarritoNuevo(to, 'nuevo');
      // v1.3: entrega, observaciones, datos sin formulario y plato repetido.
      case 'ent_dom': case 'ent_rec':
        if (!this.pedidoPendiente(to)) return whatsappService.sendMessage(to, SIN_PEDIDO);
        recordar(to, { entrega: option === 'ent_dom' ? 'domicilio' : 'restaurante' });
        if (sesion(to).pedido?.estado === 'datos') return this.completarSinFlow(to);
        return this.pedirConfirmacion(to);
      case 'obs_no':
        if (!this.pedidoPendiente(to)) return whatsappService.sendMessage(to, SIN_PEDIDO);
        recordar(to, { obsListas: true });
        return this.pedirConfirmacion(to);
      case 'pg_ef': case 'pg_tr':
        if (!this.pedidoPendiente(to)) return whatsappService.sendMessage(to, SIN_PEDIDO);
        recordar(to, { pago: PAGO_POR_BOTON[option] });
        if (sesion(to).pedido?.estado === 'datos') return this.completarSinFlow(to);
        return this.recordarPedido(to);
      case 'sf_ok':
        if (!this.pedidoPendiente(to) || sesion(to).pedido?.estado !== 'datos') return whatsappService.sendMessage(to, SIN_PEDIDO);
        return this.completarSinFlow(to);
      case 'sf_form':
        if (!this.pedidoPendiente(to)) return whatsappService.sendMessage(to, SIN_PEDIDO);
        if (!config.USAR_FLOW_PEDIDO) return this.completarSinFlow(to); // v1.4: no hay formulario
        await this.menuPedido(to);
        if (autoEnvios.has(to)) this.programarEnvioAuto(to); // le damos otro rato para llenarlo
        return;
      case 'dup_misma': return this.resolverDuplicado(to, 'misma');
      case 'dup_otra': return this.resolverDuplicado(to, 'otra');
      case 'dup_total': return this.resolverDuplicado(to, 'total');
      default: break;
    }
    if (typeof option === 'string' && option.startsWith('cat:')) {
      const key = option.slice(4);
      const enviado = await this.menuCarta(to, key);
      // Después de la comida: "¿Deseas bebida o postre?".
      if (enviado && key === 'comidas') await this.botonSi(to);
      return;
    }
    switch (option) {
      case 'option_1':
        // v1.3: la lista "¿Qué se te antoja hoy?" sale UNA vez por turno; después, solo lo que pida.
        await this.menuPrincipal(to);
        break;
      case 'ver_carta':
        await this.sendMedia(to); // el PDF (CARTA_URL) o, sin PDF, la lista de cartas
        break;
      case 'option_3':
        this.assistandState[to] = { step: 'question' };
        response = 'Realiza tu pregunta: ';
        break;
      case 'option_4':
        response = `Te esperamos en ${negocio.nombre}! 📍`;
        await this.sendLocation(to);
        break;
      case 'option_5':
        response = "Es un placer para nosotros servirte, que disfrutes de tu pedido 😊👩‍🍳\nVuelve pronto!";
        break;
      case 'op_3':
        response = 'Escribe a nuestro Whatsapp personal🤗';
        await this.sendContact(to);
        break;
      case 'si':
        await this.menuCartas(to, { soloBebidasYPostres: true });
        break;
      default:
        this.assistandState[to] = { step: 'question' };
    }
    if (response) {
      await whatsappService.sendMessage(to, response);
    }
  }

  /** (Compatibilidad) Antes mandaba el Flow de una vez; ahora primero se confirma el pedido. */
  async handleHiringFlow(to) {
    return this.pedirConfirmacion(to);
  }

  /**
   * Cobro según el medio de pago elegido en el Flow (Efectivo o Transferencia).
   * Se usa al llenar el Flow y también para los ADICIONALES (mismos datos, sin volver a llenarlo).
   * Devuelve el texto para el cliente.
   */
  async cobrarPedido(to, datosPedido, pedidoStr, { adicional = false } = {}) {
    let response;
    // v1.3: las observaciones también van en el aviso al negocio (no solo en la comanda de Loggro), y se
    // marca el pedido que llegó por el chat (sin el formulario).
    const rec = String(datosPedido?.datos?.recomendacion ?? '').trim();
    const porChat = datosPedido?.datos?.porChat && !adicional ? '  |  💬 Pedido por chat (sin formulario)' : '';
    const pedidoStrTemplate = `${String(pedidoStr ?? '').replace(/\n/g, '  |  ')}${rec && !adicional ? `  |  📝 ${rec}` : ''}${porChat}`;
    const entrega = entregaTexto(datosPedido.datos);
    const pago = String(datosPedido.datos.pago ?? '').trim();
    userOrderDataMap[to] = { ...datosPedido.datos, address: entrega, monto: datosPedido.monto, pedidoStr: pedidoStrTemplate };
    if (/transferencia|nequi|daviplata|bancolombia/i.test(pago)) {
      sesion(to).esperandoComprobante = true;
      response = `*Resumen de tu pedido*🛒:\n\n${pedidoStr}\n*Total:* ${cop(datosPedido.monto)} COP\n\n${negocio.cuentasBancarias}\n\nLuego, envíanos el comprobante de la transferencia (captura) para confirmar tu pedido 😊`;
    } else {
      // Efectivo (o cualquier otro medio que no requiera comprobante): el pedido queda recibido ya.
      const templateVars = [
        datosPedido.datos.name,
        datosPedido.datos.phone,
        entrega,
        pedidoStrTemplate,
        pago || 'Efectivo',
        datosPedido.monto ? datosPedido.monto.toLocaleString('es-CO') : ""
      ];
      await this.avisarNumerosOficiales(PLANTILLA_PEDIDO, negocio.imagenPedido, templateVars);
      response = adicional
        ? `✅ ¡Adicional recibido! Lo sumamos a tu pedido.\n*Total del adicional:* ${cop(datosPedido.monto)} (pagas al recibir) 🤗`
        : "✅¡Pedido recibido!\nPronto nos pondremos en contacto contigo! 🤗";
    }
    return response;
  }

  async respFlow(to, screen, datosPedido, pedidoStr) {
    if (screen !== "SUMMARY") return;
    // v1.3: el pedido ya se había enviado con los datos del chat y luego llenó el formulario:
    // no se cobra ni se avisa otra vez (flow.js tampoco repite la comanda).
    const ped = obtenerSesion(to)?.pedido;
    if (ped?.porChat && ped.flowTardio) {
      ped.flowTardio = false;
      if (datosPedido && ped.datos) datosPedido.datos = ped.datos;
      await whatsappService.sendMessage(to, 'Tu pedido ya lo habíamos enviado a la cocina ✅ con los datos que nos diste por el chat. Si necesitas cambiar algo, escríbele a un asesor 👇');
      await this.sendContact(to);
      return;
    }
    if (!datosPedido?.datos) {
      await whatsappService.sendMessage(to, 'No encontré los datos de tu pedido 😔. Vuelve a enviarlo desde el carrito, por favor.');
      return;
    }
    // v1.1: lo que puso en el Flow queda en la memoria del turno (para "¿y el valor?", adicionales, la IA).
    // (v1.3: la entrega no: el siguiente pedido la vuelve a preguntar; la de este pedido queda en s.pedido.datos.)
    recordar(to, { pago: datosPedido.datos.pago, nombre: datosPedido.datos.name });
    // Domicilio solo si eligió "domicilio" en el Flow, y una sola vez aunque el Flow llegue repetido.
    if (esDomicilio(datosPedido.datos) && !datosPedido.domicilioIncluido) {
      datosPedido.monto = Number(datosPedido.monto || 0) + valorDomicilio(datosPedido.datos);
      datosPedido.domicilioIncluido = true;
    }
    const response = await this.cobrarPedido(to, datosPedido, pedidoStr);
    if (response) await whatsappService.sendMessage(to, response);
  }

  /** Comprobante de transferencia (imagen) → S3 → aviso a los números oficiales. */
  async recibirComprobante(message) {
    const from = message.from;
    sesion(from).esperandoComprobante = false;
    const datosUsuario = userOrderDataMap[from] || {};
    let publicUrl = negocio.imagenPedido;
    try {
      const imageBuffer = await downloadImageFromMeta(message.image.url);
      publicUrl = await uploadToPublicStorage(imageBuffer, message.image.mime_type);
    } catch (error) {
      logAxiosError('comprobante', error);
      // El aviso sale con la imagen genérica en vez de la foto del comprobante.
      reportarFalla(error, { to: from, level: 'warning', step: 'descargar el comprobante de Meta y subirlo a S3' });
    }
    const templateVars = [
      datosUsuario.name || "",
      datosUsuario.phone || "",
      datosUsuario.address || "",
      datosUsuario.pedidoStr || "",
      datosUsuario.pago || "",
      datosUsuario.monto ? datosUsuario.monto.toLocaleString('es-CO') : "",
    ];
    await this.avisarNumerosOficiales(PLANTILLA_COMPROBANTE, publicUrl, templateVars);
    await whatsappService.sendMessage(from, "Gracias por compartirnos el comprobante de tu pago ✅\n\nPronto nos pondremos en contacto contigo para confirmar tu pedido 😊");
  }

  async avisarNumerosOficiales(plantilla, imagen, templateVars) {
    if (!negocio.numerosOficiales.length) {
      console.warn('[avisos] NOTIFY_NUMBERS vacío: nadie recibe el aviso del pedido. Configura los números en Railway.');
      reportarFalla(new Error('NOTIFY_NUMBERS vacío: nadie del negocio recibió el aviso del pedido'), { step: `avisar al negocio (plantilla ${plantilla})`, pendingMessage: { type: 'template', template: { name: plantilla }, variables: templateVars } });
      return;
    }
    for (const numero of negocio.numerosOficiales) {
      await whatsappService.sendTemplateComprobantePago(numero, plantilla, imagen, templateVars);
    }
  }

  async helpMenu(to) {
    const response = `Bienvenido al menú de ayuda de *${negocio.nombre}*\n\nPara hacer una pregunta escríbela finalizando con el signo *?*\n\nPara pedir escribe *Pedir* (o el nombre del plato: "quiero 2 tacos de birria")\nPara ver la carta escribe *Carta* o *Menú*\nPara hablar con un asesor escribe *Asesor*\nPara la ubicación escribe *Ubicación*\n\nEspero te sirva! 😊`;
    await whatsappService.sendMessage(to, response);
  }

  /** Carta en PDF/imagen si hay URL configurada; si no, el menú de cartas del catálogo. */
  async sendMedia(to) {
    const c = negocio.carta;
    if (!c.url) return this.menuCartas(to);
    await whatsappService.sendMessage(to, "Espera que cargue la carta... 📄");
    const tipo = /\.(png|jpe?g|webp)(\?|$)/i.test(c.url) ? 'image' : 'document';
    await whatsappService.sendMediaMessage(to, tipo, c.url, c.caption, c.filename);
  }

  /** Fila del pedido en Google Sheets (SPREADSHEETID_PEDIDO). */
  completeHiring(productos, data, numero) {
    const fechayhora = new Date().toLocaleString('es-CO', { timeZone: 'America/Bogota' });
    const spreadsheetId = process.env.SPREADSHEETID_PEDIDO;
    const userData = [
      numero,
      data.name,
      productos,
      entregaTexto(data), // "Domicilio" o "Recoger en el restaurante"
      data.phone,
      data.pago,
      data.recomendacion,
      fechayhora,
    ];
    paymentRowMap[numero] = fechayhora;
    if (spreadsheetId) appendToSheet(userData, spreadsheetId);
  }

  /** Comanda en Loggro POS: cada producto con su área de preparación (sale del JSON de Loggro). */
  completeOrder(productos, data, { adicional = false } = {}) {
    const locationStock = config.LOGGRO_LOCATION_STOCK || LOGGRO_LOCATION_STOCK;
    const orders = (productos ?? []).map(item => ({
      product: item.product_retailer_id,
      locationStock,
      waiterOrderArea: areaPorId[item.product_retailer_id] ?? null,
      quantity: item.quantity,
      unit_price: item.item_price,
      notes: data.recomendacion || ""
    }));

    // Si hay domicilio y existe el producto "Domicilio" en Loggro, va como un producto más.
    if (!adicional && esDomicilio(data) && config.LOGGRO_DOMICILIO_PRODUCT_ID && negocio.domicilio) {
      orders.push({
        product: config.LOGGRO_DOMICILIO_PRODUCT_ID,
        locationStock,
        quantity: 1,
        unit_price: negocio.domicilio,
        notes: "Domicilio"
      });
    }

    const pedidoLoggro = {
      table: config.LOGGRO_TABLE_ID,
      groupName: `${adicional ? '➕ ADICIONAL\n' : ''}${data.porChat && !adicional ? '💬 PEDIDO POR CHAT (sin formulario)\n' : ''}Nombre: ${data.name}\nTeléfono: ${data.phone}\nEntrega: ${entregaTexto(data)}`,
      orders
    };

    enviarPedidoALoggro(pedidoLoggro); // no lanza errores (ver loggroService.js)
  }

  /**
   * Respuesta de la IA del CRM. Si el cliente tiene un pedido sin terminar, después
   * de responder se le recuerda (sin perder el pedido); si no, "¿Resolví tu pregunta?"
   * solo cuando fue una pregunta.
   */
  async handleAssistandFlow(to, message, { botones = true } = {}) {
    delete this.assistandState[to];
    const response = (await geminiService(message, to)) ?? AI_UNAVAILABLE;
    await whatsappService.sendMessage(to, response);
    if (this.pedidoPendiente(to)) {
      await this.recordarPedido(to);
    } else if (botones) {
      await whatsappService.sendInteractiveButtons(to, "¿Resolví tu pregunta?", [
        { type: 'reply', reply: { id: 'option_4', title: "Si, Gracias 😊" } },
        { type: 'reply', reply: { id: 'option_3', title: 'Hacer otra pregunta' } },
      ]);
    }
  }

  async handleAssistand(to, message) {
    const state = this.assistandState[to];
    let response;

    switch (state?.step) {
      case 'question':
        response = (await geminiService(message, to)) ?? AI_UNAVAILABLE;
        break;
      default:
        response = "Lo siento 😔 no entendí tu respuesta\nPor Favor, elige una de las opciones del menú.";
    }

    delete this.assistandState[to];
    await whatsappService.sendMessage(to, response);
  }

  async sendContact(to) {
    await whatsappService.sendContactMessage(to, negocio.contacto);
  }

  async sendLocation(to) {
    const { latitude, longitude, name, address } = negocio.ubicacion;
    if (latitude == null || longitude == null) {
      console.warn('[ubicacion] faltan UBICACION_LAT y UBICACION_LNG en Railway: se envía la dirección con el enlace de Google Maps');
      const mapa = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name}, ${address}`)}`;
      await whatsappService.sendMessage(to, `📍 *${name}*\n${address}\n\nCómo llegar: ${mapa}`);
      return;
    }
    await whatsappService.sendLocationMessage(to, latitude, longitude, name, address);
  }

  // ===========================================================================
  //  v3.5 · Conversación
  // ===========================================================================

  /**
   * Texto del cliente dentro del horario.
   *  1. Saludo: la bienvenida sale UNA vez por turno; "hola, ¿se demora?" atiende la pregunta.
   *  2. "gracias", "ok" → respuesta corta (nunca la bienvenida otra vez).
   *  3. Palabras clave de siempre (ayuda, carta, menú, ubicación, asesor).
   *  4. Preguntas generales (tiempos, pagos, domicilio, estado del pedido) → IA del CRM.
   *  5. Platos ("me regalas 3 tacos de birria") → búsqueda con IA → tarjetas / carrusel.
   *  6. Todo lo demás → IA del CRM (antes quedaba sin respuesta).
   * Si hay un pedido sin terminar, se le recuerda después de responder.
   */
  async atenderTexto(from, message, senderInfo) {
    try {
      return await this.responderTexto(from, message, senderInfo);
    } finally {
      await whatsappService.markAsRead(message.id);
    }
  }

  async responderTexto(from, message, senderInfo) {
    const texto = String(message.text?.body ?? '').trim();
    const s = sesion(from);

    const { saludo, resto } = separarSaludo(texto);
    if (saludo) {
      const turno = turnoActual() ?? 'fuera';
      const primeraVez = s.bienvenidaTurno !== turno;
      if (primeraVez) {
        s.bienvenidaTurno = turno;
        await this.sendWelcomeMessage(from, message.id, senderInfo);
      }
      if (!resto) {
        if (!primeraVez) {
          const nombre = this.firstName(senderInfo);
          await whatsappService.sendMessage(from, `¡Hola de nuevo${nombre ? `, ${nombre}` : ''}! 😊 ¿En qué te puedo ayudar?`);
        }
        if (this.pedidoPendiente(from)) await this.recordarPedido(from);
        else if (primeraVez) await this.sendWelcomeMenu(from);
        return;
      }
    }

    // v3.10: paso del pedido ("¿domicilio o recoger?", "¿alguna observación?", datos que faltan) y
    // observaciones para la cocina ("sin cebolla", "No quiero que le echen salsa de piña") antes de todo.
    const previo = await this.atenderPasoYObservaciones(from, saludo ? resto : texto);
    if (previo.atendido) return;
    const t = previo.texto;
    const lower = t.toLowerCase().trim();
    const pregunta = this.isQuestion(lower);

    // v3.9: pago, recoger/domicilio y dirección que el cliente escriba en cualquier momento.
    const anotados = datosEnTexto(t);
    // v3.12: la dirección con sus mayúsculas y tildes ("barrio La Granja"): el texto sin observaciones viene normalizado.
    if (anotados.direccion) {
      const dirOriginal = direccionEnTexto(saludo ? resto : texto);
      if (dirOriginal && normalizar(dirOriginal) === normalizar(anotados.direccion)) anotados.direccion = dirOriginal;
    }
    if (Object.keys(anotados).length) recordar(from, anotados);
    // v3.9: "¿y el valor?", "pago por transferencia", "a domicilio a la calle…" con un pedido en curso → respuesta directa.
    if (await this.responderSobrePedido(from, t, anotados)) return;

    if (esCortesia(t)) {
      await whatsappService.sendMessage(from, this.pedidoPendiente(from) ? '¡Con gusto! 😊' : '¡Con gusto! 😊 Aquí estamos si necesitas algo más.');
      if (this.pedidoPendiente(from)) await this.recordarPedido(from);
      return;
    }
    if (esCancelar(t) && this.pedidoPendiente(from)) return this.cancelarPedido(from);

    // Palabras clave (igual que antes).
    if (lower === 'ayuda') return this.helpMenu(from);
    // v1.2: "carta" → el PDF; "menú" → catálogo, carta del tema o la página web (ver menuYCartas.js).
    if (await this.atenderMenuOCarta(from, t)) return;
    // v1.2: "¿hay servicio?", "¿están abiertos?", "¿a qué hora cierran?" → con la hora real de Colombia.
    if (esPreguntaDeServicio(t)) {
      await whatsappService.sendMessage(from, respuestaServicio());
      if (this.pedidoPendiente(from)) await this.recordarPedido(from);
      return;
    }
    if (lower === 'ubicacion' || lower === 'ubicación') return this.sendLocation(from);
    if (lower === 'asesor') return this.sendContact(from);

    // "Hacer otra pregunta" o preguntas de tiempos, pagos, domicilio, estado del pedido → IA.
    // v3.9: un pedido con datos de pago ("3 tacos, pago por transferencia") no es una pregunta general.
    const esPedido = hablaDePlatos(t) && (!pregunta || esPeticionDeProducto(t));
    if (this.assistandState[from] || (esPreguntaGeneral(t) && !esPedido)) return this.handleAssistandFlow(from, t, { botones: pregunta });

    // Platos: la IA completa el nombre y se muestran las tarjetas del catálogo.
    // v3.6: "¿qué hamburguesas tienes?", "¿tienen malteadas?" piden un producto: solo tarjetas, sin texto de la IA.
    const pideProducto = !pregunta || esPeticionDeProducto(t);
    // v1.3: pedido escrito sin carrito ("me regalas 3 tacos de birria, pago en efectivo") → al pedido.
    if (await this.pedidoPorTexto(from, t, { pregunta })) return;
    if (hablaDePlatos(t)) {
      const { tarjetas, sinFoto } = await buscarPlatos(from, t);
      // v3.10: si después dice "me puedes vender una", es este producto (si se sabe cuál es exactamente).
      const exacto = tarjetas.length === 1 ? resolverPedazo(t) : null;
      s.ultimaTarjeta = exacto?.estado === 'ok' ? { id: exacto.id, at: Date.now() } : null;
      const carta = this.cartaPorTexto(lower);
      if (tarjetas.length > 10 && carta && pideProducto) return this.handleMenuOption(from, `cat:${carta}`); // "quiero una pizza" → la carta completa
      if (tarjetas.length) {
        if (!pideProducto) {
          // "¿la quesabirria qué trae?": responde la IA y debajo quedan las tarjetas para pedir.
          const respuesta = await geminiService(t, from);
          if (respuesta) await whatsappService.sendMessage(from, respuesta);
        }
        await enviarTarjetas(from, tarjetas, t);
        return;
      }
      if (sinFoto?.length && pideProducto) {
        // Lo pidió, pero todavía no tiene foto en Meta (no sale en el catálogo de WhatsApp).
        await whatsappService.sendMessage(from, textoSinFoto(sinFoto));
        return;
      }
    }
    const carta = this.cartaPorTexto(lower);
    if (carta && !pregunta) return this.handleMenuOption(from, `cat:${carta}`);
    if (!pregunta && this.isOrder(lower)) {
      if (this.pedidoPendiente(from)) return this.recordarPedido(from);
      return this.handleMenuOption(from, 'option_1');
    }
    return this.handleAssistandFlow(from, t, { botones: pregunta });
  }

  // ===========================================================================
  //  v3.5 · Pedido: confirmar, agregar, cambiar, recordatorios y adicionales
  // ===========================================================================

  /** Pedido del carrito que todavía no tiene los datos del Flow. */
  pedidoPendiente(to) {
    const s = obtenerSesion(to);
    return Boolean(s?.pedido && ['confirmar', 'datos'].includes(s.pedido.estado) && s.productos?.length);
  }

  /** Nombres y total de un carrito (los nombres salen de src/data/catalogo.js). */
  resumenCarrito(items) {
    const lineas = items.map((item) => {
      const nombre = nombrePorId[item.product_retailer_id] || item.product_retailer_id;
      if (!nombrePorId[item.product_retailer_id]) console.warn('[pedido] producto sin nombre en data/catalogo.js:', item.product_retailer_id);
      return `${nombre} x${item.quantity}`;
    });
    const monto = items.reduce((t, i) => t + (Number(i.item_price) || 0) * (Number(i.quantity) || 1), 0);
    return { pedidoStr: lineas.join('\n'), monto };
  }

  /** Carrito que llega del catálogo de WhatsApp ("Pedido del catálogo"). */
  async recibirCarrito(to, order) {
    const items = (order?.product_items ?? []).map((i) => ({
      product_retailer_id: String(i.product_retailer_id),
      quantity: Number(i.quantity) || 1,
      item_price: Number(i.item_price) || 0,
      currency: i.currency,
    }));
    if (!items.length) return;
    const s = sesion(to);

    if (!isWithinBusinessHours() && to !== '573161763710') {
      await whatsappService.sendMessage(to, `🌙 En este momento estamos cerrados. Recibimos pedidos ${negocio.horarioTexto()}.\nTu carrito queda guardado en WhatsApp 🛒: envíalo de nuevo cuando abramos 😊`);
      return;
    }

    // ¿Ya llenó el Flow hace poco? Puede ser un ADICIONAL a ese pedido.
    const p = s.pedido;
    if (p?.estado === 'enviado' && p.datos && Date.now() - (p.ultimoAt ?? p.enviadoAt ?? 0) < config.ADICIONAL_MINUTOS * 60000) {
      s.carritoNuevo = items;
      const { pedidoStr, monto } = this.resumenCarrito(items);
      await whatsappService.sendInteractiveButtons(to, `Recibí estos productos 🛒\n\n${pedidoStr}\n*Total:* ${cop(monto)}\n\n¿Son un *adicional* para el pedido que ya enviaste? (mismos datos de entrega y pago, sin volver a llenar el formulario)`.slice(0, 1024), [
        { type: 'reply', reply: { id: 'ad_si', title: 'Sí, es adicional' } },
        { type: 'reply', reply: { id: 'ad_no', title: 'Es un pedido nuevo' } },
      ]);
      return;
    }

    // ¿Tiene un pedido sin terminar? Se suma o se reemplaza (lo que haya elegido, o se le pregunta).
    if (this.pedidoPendiente(to)) {
      if (s.modoCarrito) {
        const modo = s.modoCarrito;
        s.modoCarrito = null;
        return this.aplicarCarrito(to, items, modo);
      }
      s.carritoNuevo = items;
      const nuevo = this.resumenCarrito(items);
      await whatsappService.sendInteractiveButtons(to, `Ya tienes un pedido sin terminar:\n\n${s.pedidoStr}\n\nY acabas de enviar:\n\n${nuevo.pedidoStr}\n\n¿Qué hago con estos productos?`.slice(0, 1024), [
        { type: 'reply', reply: { id: 'cart_sumar', title: 'Agregar al pedido' } },
        { type: 'reply', reply: { id: 'cart_reemplazar', title: 'Reemplazar pedido' } },
      ]);
      return;
    }
    return this.aplicarCarrito(to, items, 'nuevo');
  }

  /** Arma el pedido con el carrito (nuevo, sumado al anterior o reemplazándolo) y pide confirmarlo. */
  async aplicarCarrito(to, items, modo = 'nuevo') {
    const s = sesion(to);
    let lista = items;
    if (modo === 'agregar' && s.productos?.length) {
      const porId = new Map(s.productos.map((i) => [i.product_retailer_id, { ...i }]));
      for (const i of items) {
        const actual = porId.get(i.product_retailer_id);
        if (actual) actual.quantity = (Number(actual.quantity) || 0) + (Number(i.quantity) || 0);
        else porId.set(i.product_retailer_id, { ...i });
      }
      lista = [...porId.values()];
    }
    const { pedidoStr, monto } = this.resumenCarrito(lista);
    nuevoPedido(to, { productos: lista, pedidoStr, monto });
    const recordatorios = modo === 'nuevo' ? 0 : s.pedido?.recordatorios ?? 0;
    s.pedido = { estado: 'confirmar', creadoAt: Date.now(), recordatorios };
    s.carritoNuevo = null;
    s.modoCarrito = null;
    await this.pedirConfirmacion(to, { modo });
    this.programarRecordatorio(to);
  }

  /**
   * v3.10 (como BlackStationBot v3.11) · Siguiente paso del pedido (carrito o texto), en este orden:
   *   1. "¿Es para domicilio o para recoger?" (sin mostrar el subtotal todavía);
   *   2. "¿Alguna observación para la cocina?" (salvo que ya la haya dicho en el chat);
   *   3. resumen con el TOTAL (con el domicilio si es a domicilio) → Confirmar / Agregar más / Cambiar.
   */
  async pedirConfirmacion(to, { modo = 'nuevo', intro: antes = '' } = {}) {
    const s = sesion(to);
    if (!s.pedido) s.pedido = { estado: 'confirmar', creadoAt: Date.now(), recordatorios: 0 };
    const p = s.pedido;
    const d = datosDe(to);
    const intro = `${antes}${modo === 'agregar' ? '✅ Listo, lo agregué.\n\n' : modo === 'reemplazar' ? '✅ Listo, cambié tu pedido.\n\n' : ''}`;
    if (!['domicilio', 'restaurante'].includes(d.entrega)) {
      p.paso = 'entrega';
      await whatsappService.sendInteractiveButtons(to, `${intro}*Tu pedido* 🛒\n\n${s.pedidoStr}\n\n¿Es para *domicilio* o para *recoger* en el restaurante?`.slice(0, 1024), BOTONES_ENTREGA);
      return;
    }
    if (!d.obsListas && !this.observaciones(to).length) {
      p.paso = 'obs';
      const entrega = `${d.entrega === 'domicilio' ? `🛵 Para domicilio${d.direccion ? ` (${d.direccion})` : ''}` : '🏠 Para recoger en el restaurante'}${d.pago ? ` · pagas ${TEXTO_PAGO[d.pago] ?? d.pago}` : ''} 👌`;
      // Si acaba de agregar o cambiar algo, se le muestra cómo quedó el pedido.
      const lista = modo !== 'nuevo' ? `*Tu pedido* 🛒\n\n${s.pedidoStr}\n\n` : '';
      await whatsappService.sendInteractiveButtons(to, `${intro}${lista}${entrega}\n\n¿Tienes alguna *observación* para la cocina? ✍️\nEscríbela aquí (ej.: _sin cebolla_, _poca salsa_) o toca *Sin observaciones*.`.slice(0, 1024), BOTONES_OBS);
      return;
    }
    p.paso = 'confirmar';
    await whatsappService.sendInteractiveButtons(to, `${intro}${this.textoResumenPedido(to)}\n\n¿Está todo bien?`.slice(0, 1024), BOTONES_CONFIRMAR);
  }

  /** Resumen con el total: "Subtotal / Domicilio / *Total*" o solo "*Total*" si recoge. */
  textoResumenPedido(to) {
    const s = sesion(to);
    const d = datosDe(to);
    const subtotal = Number(s.datosPedido?.monto || 0);
    const conDomicilio = d.entrega === 'domicilio' && Number(negocio.domicilio) > 0;
    const lineas = ['*Tu pedido* 🛒', '', s.pedidoStr, ''];
    if (conDomicilio) lineas.push(`Subtotal: ${cop(subtotal)}`, `Domicilio: ${cop(negocio.domicilio)}`, `*Total: ${cop(subtotal + Number(negocio.domicilio))}*`);
    else lineas.push(`*Total: ${cop(subtotal)}*`);
    if (d.entrega === 'domicilio') lineas.push(`🛵 A domicilio${d.direccion ? ` (${d.direccion})` : ''}`);
    else if (d.entrega === 'restaurante') lineas.push('🏠 Recoges en el restaurante');
    if (d.pago) lineas.push(`💳 Pagas ${TEXTO_PAGO[d.pago] ?? d.pago}`);
    const obs = this.observaciones(to);
    if (obs.length) lineas.push(`📝 Observaciones: ${obs.join(' · ')}`);
    return lineas.join('\n');
  }

  /** v3.9: "📝 Anoté: a domicilio (Calle 10 # 9-133) · pagas en efectivo" (lo que el cliente ya dijo). */
  textoAnotado(to) {
    const d = datosDe(to);
    const partes = [];
    if (d.entrega === 'restaurante') partes.push('recoges en el restaurante');
    if (d.entrega === 'domicilio') partes.push(`a domicilio${d.direccion ? ` (${d.direccion})` : ''}`);
    if (d.pago) partes.push(`pagas ${TEXTO_PAGO[d.pago] ?? d.pago}`);
    return partes.length ? `\n📝 Anoté: ${partes.join(' · ')}` : '';
  }

  /**
   * v3.9: respuestas directas sobre el pedido en curso, sin pasar por la IA:
   *   · "¿y el valor?", "¿cuánto es?" → el total de su pedido (y las cuentas si ya lo envió con transferencia);
   *   · "pago por transferencia" / "paso a recoger" / "a domicilio a la calle…" (sin pedir un plato) → se anota y:
   *     pedido sin terminar → se le recuerda; pedido ya enviado → cuentas con el total.
   * Devuelve true si respondió.
   */
  async responderSobrePedido(to, t, anotados) {
    const s = sesion(to);
    const n = normalizar(t).replace(/[¿?¡!.,]/g, ' ').replace(/\s+/g, ' ').trim();
    const palabras = n.split(' ').filter(Boolean).length;
    const nombraPlato = hablaDePlatos(t);
    const pendiente = this.pedidoPendiente(to);
    const p = s.pedido;
    const enviado = p?.estado === 'enviado' && Date.now() - (p.ultimoAt ?? p.enviadoAt ?? 0) < 3 * 3600 * 1000;
    const preguntaTotal = palabras <= 8 && !nombraPlato && /\b(valor|total|cuanto (es|seria|serian|queda|quedaria|me sale|sale|debo|le debo|te debo|pago|toca|hay que pagar)|cuanto (vale|cuesta) (todo|el pedido|en total|mi pedido))\b/.test(n);
    const d = datosDe(to);
    const cuentas = `${negocio.cuentasBancarias}\n\nCuando transfieras, envíanos la captura del comprobante 😊`;

    if (preguntaTotal && (pendiente || enviado)) {
      if (enviado) {
        await whatsappService.sendMessage(to, `El total de tu pedido es *${cop(s.datosPedido?.monto)}* 🧾\n\n${s.pedidoStr}`);
        if ((p.datos?.pago ?? d.pago) === 'Transferencia') { sesion(to).esperandoComprobante = true; await whatsappService.sendMessage(to, cuentas); }
        return true;
      }
      // v3.10: el total depende de domicilio / recoger: si aún no lo sabemos, se pregunta primero.
      if (p.estado === 'confirmar') {
        if (!['domicilio', 'restaurante'].includes(d.entrega)) { await this.pedirConfirmacion(to, { intro: 'Te digo el total apenas me digas cómo lo recibes 😊\n\n' }); return true; }
        if (p.paso !== 'confirmar') {
          const sub = Number(s.datosPedido?.monto || 0);
          const total = d.entrega === 'domicilio' ? sub + Number(negocio.domicilio || 0) : sub;
          await this.pedirConfirmacion(to, { intro: `El total de tu pedido es *${cop(total)}*${d.entrega === 'domicilio' ? ' (con domicilio)' : ''} 🧾\n\n` });
          return true;
        }
        await whatsappService.sendInteractiveButtons(to, `${this.textoResumenPedido(to)}\n\n¿Lo confirmamos?`.slice(0, 1024), BOTONES_CONFIRMAR);
      } else {
        const resumen = `Tu pedido va así 🧾\n\n${this.textoResumenPedido(to)}`;
        await whatsappService.sendMessage(to, resumen);
        await this.menuPedido(to, { header: '¿Seguimos con tu pedido? 😊', body: 'Solo falta que llenes tus datos de entrega y pago. Toca *Pedido* 👇' });
      }
      return true;
    }

    if (!Object.keys(anotados).length || nombraPlato || palabras > 18) return false;
    const partes = [];
    if (anotados.entrega === 'restaurante') partes.push('recoges en el restaurante');
    if (anotados.entrega === 'domicilio') partes.push(`es a domicilio${anotados.direccion ? ` (${anotados.direccion})` : ''}`);
    if (anotados.pago) partes.push(`pagas ${TEXTO_PAGO[anotados.pago] ?? anotados.pago}`);
    const anote = `Listo, anoté que ${partes.join(' y ')} 👌`;
    if (enviado) {
      if (anotados.pago === 'Transferencia') { sesion(to).esperandoComprobante = true; await whatsappService.sendMessage(to, `${anote}\nEl total es *${cop(s.datosPedido?.monto)}*.\n\n${cuentas}`); return true; }
      await whatsappService.sendMessage(to, `${anote}. Ya se lo aviso al restaurante 😊`);
      return true;
    }
    if (pendiente) {
      await whatsappService.sendMessage(to, anote);
      // v3.10: le estábamos pidiendo los datos por el chat → seguimos (o se envía el pedido).
      if (config.PEDIDO_SIN_FLOW && p.estado === 'datos' && p.pidiendo) { await this.completarSinFlow(to); return true; }
      await this.recordarPedido(to);
      return true;
    }
    await whatsappService.sendMessage(to, `${anote}\n¿Qué te gustaría pedir? Escribe el plato o toca *Pedir* 😊`);
    return true;
  }

  /** Confirmó: se manda el Flow de datos (entrega y pago). */
  async confirmarPedido(to) {
    const s = sesion(to);
    if (!this.pedidoPendiente(to)) {
      await whatsappService.sendMessage(to, 'No encontré un pedido pendiente 🤔. Arma tu carrito 🛒 y envíalo, por favor.');
      return;
    }
    // v1.4: sin el Flow, "Confirmar pedido ✅" es igual a escribir "confirmo": se piden por el chat los
    // datos que falten y el pedido sale a la cocina.
    if (!config.USAR_FLOW_PEDIDO) return this.confirmarPorTexto(to, '');
    s.pedido.estado = 'datos';
    await this.menuPedido(to);
    this.programarRecordatorio(to);
  }

  /** "Agregar más" / "Cambiar pedido": el próximo carrito se suma o reemplaza sin preguntar. */
  async prepararCarrito(to, modo) {
    const s = sesion(to);
    if (!this.pedidoPendiente(to)) {
      await whatsappService.sendMessage(to, 'No encontré un pedido pendiente 🤔. Arma tu carrito 🛒 y envíalo, por favor.');
      return;
    }
    s.modoCarrito = modo;
    // v3.11: "Agregar más" ya no repite toda la carta: se le pregunta qué quiere y se le muestra solo eso
    // (carrusel o la carta de esa categoría). La carta completa solo sale si aún no la vio en este turno.
    if (modo === 'agregar') {
      await this.ofrecerMas(to);
    } else {
      await whatsappService.sendMessage(to, 'Claro 👌 Arma tu carrito 🛒 con el pedido como lo quieres y envíalo: reemplazo el anterior.\n\n💡 En el carrito puedes cambiar cantidades o quitar productos antes de enviarlo. También puedes escribirme cómo lo quieres.');
      if (!this.menuYaVisto(to)) await this.menuCartas(to);
    }
    this.programarRecordatorio(to);
  }

  /** Respuesta a "¿Agregar o reemplazar?" / "¿Es adicional?" sobre el último carrito. */
  async usarCarritoNuevo(to, modo) {
    const s = sesion(to);
    if (!s.carritoNuevo?.length) {
      await whatsappService.sendMessage(to, 'No encontré los productos 🤔. Envía el carrito de nuevo, por favor.');
      return;
    }
    if (modo === 'nuevo') s.pedido = null; // pedido nuevo (el anterior ya se envió)
    return this.aplicarCarrito(to, s.carritoNuevo, modo);
  }

  /** ADICIONAL a un pedido ya enviado: mismos datos del Flow, sin domicilio otra vez. */
  async procesarAdicional(to) {
    const s = sesion(to);
    const prev = s.pedido?.datos;
    const items = s.carritoNuevo;
    if (!prev || !items?.length) {
      await whatsappService.sendMessage(to, 'No encontré tu pedido anterior 🤔. Envía el carrito de nuevo y lo tomamos como un pedido nuevo.');
      return;
    }
    const { pedidoStr, monto } = this.resumenCarrito(items);
    const datos = { ...prev, recomendacion: [prev.recomendacion, 'ADICIONAL al pedido anterior'].filter(Boolean).join(' · ') };
    this.completeHiring(`➕ ADICIONAL\n${pedidoStr}`, datos, to);   // Google Sheets
    this.completeOrder(items, datos, { adicional: true });          // Loggro (sin domicilio)
    const response = await this.cobrarPedido(to, { monto, datos: prev, domicilioIncluido: true }, `➕ *Adicional:*\n${pedidoStr}`, { adicional: true });
    if (response) await whatsappService.sendMessage(to, response);
    s.pedido.ultimoAt = Date.now();
    s.carritoNuevo = null;
  }

  /** El cliente llenó el Flow (pantalla SUMMARY): el pedido quedó enviado. Lo llama flow.js. */
  pedidoEnviado(numero, data) {
    const s = sesion(numero);
    s.pedido = { ...(s.pedido ?? {}), estado: 'enviado', enviadoAt: Date.now(), ultimoAt: Date.now(), datos: { ...data } };
    s.modoCarrito = null;
    s.ultimaTarjeta = null;
    s.dupPendiente = null;
    // v3.10: el próximo pedido vuelve a preguntar entrega y observaciones (las de este ya van en los datos).
    olvidar(numero, 'observaciones', 'obsListas', 'entrega');
    this.cancelarEnvioAuto(numero);
    clearTimeout(temporizadores.get(numero));
    temporizadores.delete(numero);
  }

  async cancelarPedido(to) {
    const s = sesion(to);
    s.pedido = null;
    s.productos = [];
    s.pedidoStr = '';
    s.modoCarrito = null;
    s.carritoNuevo = null;
    s.dupPendiente = null;
    olvidar(to, 'observaciones', 'obsListas', 'entrega'); // v3.10
    this.cancelarEnvioAuto(to);
    clearTimeout(temporizadores.get(to));
    temporizadores.delete(to);
    await whatsappService.sendMessage(to, 'Listo, cancelé tu pedido 👍. Cuando quieras, escribe *pedir* y te muestro la carta.');
  }

  /**
   * Recordatorio del pedido sin terminar: automático (cada RECORDATORIO_PEDIDO_MIN,
   * máx. RECORDATORIO_PEDIDO_MAX veces) o justo después de responderle una pregunta.
   */
  async recordarPedido(to, { automatico = false } = {}) {
    const s = obtenerSesion(to);
    if (!s || !this.pedidoPendiente(to)) return false;
    const p = s.pedido;
    if (!automatico && p.ultimoRecordatorioAt && Date.now() - p.ultimoRecordatorioAt < 60 * 1000) return false; // no repetir en ráfaga
    p.ultimoRecordatorioAt = Date.now();
    if (automatico) p.recordatorios = (p.recordatorios ?? 0) + 1;
    const ultimo = automatico && p.recordatorios >= config.RECORDATORIO_PEDIDO_MAX;
    const cierre = ultimo ? '\n\nSi ya no lo quieres, escribe *cancelar*.' : '';
    if (p.estado === 'confirmar' && p.paso && p.paso !== 'confirmar') {
      // v3.10: seguía en "¿domicilio o recoger?" / "¿alguna observación?": se le vuelve a preguntar.
      await this.pedirConfirmacion(to, { intro: `${automatico ? '⏰ ' : ''}Tu pedido sigue esperando 🛒${cierre ? ` (${cierre.trim()})` : ''}\n\n` });
    } else if (p.estado === 'confirmar') {
      const texto = `${automatico ? '⏰ ' : ''}Tu pedido sigue esperando 🛒\n\n${this.textoResumenPedido(to)}\n\n¿Lo confirmamos?${cierre}`;
      await whatsappService.sendInteractiveButtons(to, texto.slice(0, 1024), BOTONES_CONFIRMAR);
    } else if (!config.USAR_FLOW_PEDIDO || (config.PEDIDO_SIN_FLOW && (ultimo || p.pidiendo))) {
      // v3.10: último recordatorio (o ya le estábamos pidiendo un dato): sin el formulario.
      await this.recordarSinFlow(to, { automatico, cierre });
    } else {
      await this.menuPedido(to, {
        header: automatico ? '⏰ ¿Seguimos con tu pedido?' : '¿Seguimos con tu pedido? 😊',
        body: `Solo falta que llenes tus datos de entrega y pago. Toca *Pedido* 👇${cierre}`,
      });
      // v3.10: si nos falta algún dato para poder enviarlo sin el formulario, se pregunta aquí mismo.
      if (config.PEDIDO_SIN_FLOW && automatico) {
        const falta = this.faltanSinFlow(to)[0];
        if (falta) await this.pedirDatoSinFlow(to, falta, { intro: 'O si prefieres, respóndeme aquí 👇\n\n' });
      }
    }
    if (automatico) this.programarRecordatorio(to);
    return true;
  }

  // ===========================================================================
  //  v1.3 · Observaciones para la cocina (como BlackStationBot v3.11)
  // ===========================================================================

  observaciones(to) {
    const o = datosDe(to).observaciones;
    return Array.isArray(o) ? o : [];
  }

  anotarObservaciones(to, nuevas) {
    const lista = [...this.observaciones(to)];
    for (const o of nuevas) if (o && !lista.some((x) => normalizar(x) === normalizar(o))) lista.push(o);
    recordar(to, { observaciones: lista.slice(-8), obsListas: true });
    return lista;
  }

  /** Datos del Flow + las observaciones del chat que no estén en Recomendaciones (llegan a Loggro, Sheets y al aviso). */
  conObservaciones(numero, data) {
    const obs = this.observaciones(numero);
    if (!obs.length || !data) return data;
    const rec = String(data.recomendacion ?? '').trim();
    const faltan = obs.filter((o) => !normalizar(rec).includes(normalizar(o)));
    if (!faltan.length) return data;
    return { ...data, recomendacion: [rec, ...faltan].filter(Boolean).join(' · ') };
  }

  /**
   * Antes del resto de la conversación: respuesta a "¿es la misma?", pasos del pedido (entrega,
   * observación, datos que faltan sin el formulario) y observaciones en cualquier mensaje.
   * Devuelve { atendido, texto } — texto: lo que queda del mensaje para seguir.
   */
  async atenderPasoYObservaciones(from, texto) {
    const s = sesion(from);
    const p = s.pedido;
    const pendiente = this.pedidoPendiente(from);
    const t = String(texto ?? '').trim();
    const n = normalizar(t).replace(/[¿?¡!.,]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) return { atendido: false, texto: t };
    // "¿Es la misma o quieres otra más?" → "es una sola", "la misma", "otra".
    if (s.dupPendiente) {
      const r = Date.now() - s.dupPendiente.at < 30 * 60000 ? respuestaDuplicado(t) : null;
      if (r) { await this.resolverDuplicado(from, r); return { atendido: true }; }
      s.dupPendiente = null;
    }
    // v3.11: "confirmo", "así está bien", "envíalo" → el pedido se envía con los datos que ya dio
    // (o se le piden por el chat los que falten). "sí", "ok", "listo" valen justo después del resumen.
    if (esConfirmacion(t, { debil: pendiente && p?.estado === 'confirmar' && p?.paso === 'confirmar' })) {
      await this.confirmarPorTexto(from, t);
      return { atendido: true };
    }
    // "no lo confirmes todavía", "espera", "ya te confirmo" → queda pendiente (no es una observación).
    if (pendiente && esperarConfirmacion(t)) {
      await whatsappService.sendMessage(from, 'Listo 👌 Tu pedido queda pendiente. Cuando quieras, escríbeme *confirmo* y lo envío a la cocina 😊');
      return { atendido: true };
    }
    // Datos pedidos por el chat cuando no llenó el formulario: nombre y dirección.
    if (pendiente && p?.estado === 'datos' && p.pidiendo === 'nombre') {
      const nombre = this.nombreEnTexto(t);
      if (nombre) { recordar(from, { nombre }); await this.completarSinFlow(from); return { atendido: true }; }
    }
    // v1.4: cliente con @usuario (sin número visible): "3001234567", "+57 300 123 4567".
    if (pendiente && p?.estado === 'datos' && p.pidiendo === 'celular') {
      const cel = celularEnTexto(t);
      if (cel) { recordar(from, { celular: cel }); await this.completarSinFlow(from); return { atendido: true }; }
    }
    if (pendiente && p?.estado === 'datos' && p.pidiendo === 'direccion' && !/[¿?]/.test(t) && !esCancelar(t)) {
      // Dirección reconocida ("Calle 5 # 3-20 barrio Centro") o, si no es un plato, el texto tal cual ("frente al parque").
      const dir = direccionEnTexto(t) ?? (!hablaDePlatos(t) && t.length >= 6 && t.split(/\s+/).length <= 25 ? t.replace(/\s+/g, ' ').replace(/[.!]+$/, '').trim() : null);
      if (dir) { recordar(from, { direccion: dir.slice(0, 150), entrega: 'domicilio' }); await this.completarSinFlow(from); return { atendido: true }; }
    }
    if (pendiente && (p?.paso === 'entrega' || (p?.estado === 'datos' && p.pidiendo === 'entrega'))) {
      const e = /^(a |para |por )?(domicilio|domi|que me lo traigan|traerlo|envio)( por favor| porfa)?$/.test(n) ? 'domicilio'
        : /^(para |a )?(recoger|recogerlo|recogerla|llevar|para llevar|restaurante|en el restaurante|alla|alli|en el local|comer alla|comer en el restaurante|paso yo|yo paso|lo recojo|la recojo|paso a recogerlo|paso a recogerla)( por favor| porfa)?$/.test(n) ? 'restaurante' : null;
      if (e) { recordar(from, { entrega: e }); await (p.estado === 'datos' ? this.completarSinFlow(from) : this.pedirConfirmacion(from)); return { atendido: true }; }
    }
    let { observaciones, resto } = observacionesEnTexto(t);
    if (observaciones.length) {
      // v1.3: "que la quesabirria venga sin cebolla" con la quesabirria ya en el pedido: es solo la observación.
      const delPedido = pendiente && resto && !esCompra(resto) && (() => {
        const { items } = productosEnTexto(resto);
        return items.length > 0 && items.every((i) => (s.productos ?? []).some((x) => String(x.product_retailer_id) === String(i.id)));
      })();
      const queda = !delPedido && resto && resto.split(' ').length > 1 && (hablaDePlatos(resto) || Object.keys(datosEnTexto(resto)).length);
      if (!queda) {
        // "que la papa venga bien dorada": si lo que sobra no es relleno, se anota la frase completa.
        const relleno = /^(?:(?:y|e|pero|que|la|lo|las|los|el|me|nos|le|quiero|quisiera|queremos|por favor|porfa|porfavor|gracias|ah|ahh|ok|bueno|veci|vecino|vecina|amigo|amiga|senor|senora|señor|señora|eso si|eso|todo|toda|todos|si|sí|para|mi|pedido|orden|ojo|recuerda|recuerden|porfis|please|pls|una|un|observacion|recomendacion|:)\s*)*$/;
        if (resto && !relleno.test(normalizar(resto).replace(/[.,!¡¿?]/g, ' ').replace(/\s+/g, ' ').trim()) && t.split(/\s+/).length <= 25) {
          const frase = t.replace(/\s+/g, ' ').replace(/[.!]+$/, '').trim();
          observaciones = [frase.charAt(0).toUpperCase() + frase.slice(1)];
        }
        this.anotarObservaciones(from, observaciones);
        await this.responderObservacion(from, observaciones);
        return { atendido: true };
      }
      this.anotarObservaciones(from, observaciones);
      return { atendido: false, texto: resto };
    }
    if (pendiente && p?.paso === 'obs') {
      if (sinObservaciones(t)) { recordar(from, { obsListas: true }); await this.pedirConfirmacion(from); return { atendido: true }; }
      if (/^(si|sii+|claro|si señor|si senor|si tengo|si,? tengo una|tengo una|una cosa|si,? una)$/.test(n)) {
        await whatsappService.sendInteractiveButtons(from, 'Claro 😊 Escríbeme tu observación para la cocina ✍️', BOTONES_OBS);
        return { atendido: true };
      }
      const palabras = n.split(' ').filter(Boolean).length;
      const pregunta = /^(y\s+)?(que|cual|cuales|cuanto|cuanta|cuando|donde|como|por que|porque|a que hora|hay|tienen|tiene|el valor|valor|total|precio|me (dices|das) el (valor|total))\b/.test(n)
        || /\b(valor|total|precio|cuanto|demora|demoran|tarda|tardan|horario|ubicacion|nequi|daviplata|transferencia|efectivo|pse)\b/.test(n);
      const esOtraCosa = pregunta || /^(con (mucho )?gusto|muchas gracias|mil gracias|gracias|vale|bueno|dale|listo|ok|okey|perfecto|super|genial)\b/.test(n) || hablaDePlatos(t) || esCancelar(t) || esCortesia(t) || /[¿?]/.test(t)
        || Object.keys(datosEnTexto(t)).length || /\b(carta|menu)\b/.test(n) || palabras > 25 || /^(asesor|ayuda|ubicacion|cancelar|reservar|reserva)$/.test(n);
      if (!esOtraCosa) {
        const obs = t.replace(/\s+/g, ' ').replace(/[.!]+$/, '').trim();
        this.anotarObservaciones(from, [obs.charAt(0).toUpperCase() + obs.slice(1)]);
        await this.responderObservacion(from, [obs]);
        return { atendido: true };
      }
    }
    return { atendido: false, texto: t };
  }

  /** "📝 Anoté para la cocina: …" y sigue el pedido donde iba. */
  async responderObservacion(to, obs) {
    const s = sesion(to);
    const p = s.pedido;
    const anote = `📝 Anoté para la cocina: *${obs.join(' · ')}*`;
    const enviado = p?.estado === 'enviado' && Date.now() - (p.ultimoAt ?? p.enviadoAt ?? 0) < 3 * 3600 * 1000;
    if (this.pedidoPendiente(to)) {
      if (p.estado === 'datos') {
        await whatsappService.sendMessage(to, `${anote} 👌`);
        await this.menuPedido(to, { header: 'Tu formulario actualizado 📝', body: 'Ya incluye tu observación. Toca *Pedido* para terminar 👇' });
        return;
      }
      return this.pedirConfirmacion(to, { intro: `${anote} 👌\n\n` });
    }
    if (enviado) {
      await whatsappService.sendMessage(to, `${anote}\n\nComo tu pedido ya fue enviado a la cocina, escríbele ya mismo a un asesor para que la tengan en cuenta 👇`);
      await this.sendContact(to);
      return;
    }
    await whatsappService.sendMessage(to, `${anote} 👌\nLa tendremos en cuenta en tu pedido. ¿Qué te gustaría pedir? 😊`);
  }

  // ===========================================================================
  //  v1.3 · Pedido escrito sin carrito (como BlackStationBot v3.11 y v3.13)
  // ===========================================================================

  /**
   * Precio de un producto: data/catalogo.js (precios de Loggro) o la lista "Catálogo de productos" del CRM. null si no se sabe (el producto se muestra en tarjeta).
   */
  async precioDe(to, id, nombre) {
    const local = precios[nombre];
    if (local) return local;
    try {
      const r = await searchProducts(to, nombre, { limit: 10 });
      const p = r?.items?.find((x) => String(x.id) === String(id));
      const v = Number(p?.price);
      return Number.isFinite(v) && v > 0 ? v : null;
    } catch { return null; }
  }

  /**
   * "me regalas 3 tacos de birria y una michelada, pago en efectivo", "una quesabirria para el barrio…",
   * "me puedes vender una" (después de una tarjeta). Los productos exactos (con precio conocido) entran
   * al pedido como si hubiera enviado el carrito; lo dudoso o sin precio se muestra en tarjetas.
   * Si el plato ya está en el pedido → "¿Es la misma o quieres otra más?". true si lo atendió.
   */
  async pedidoPorTexto(from, t, { pregunta }) {
    const s = sesion(from);
    const compra = esCompra(t);
    if ((/[¿?]/.test(t) && !compra) || (pregunta && !compra)) return false;
    if (/\b(cuanto|precio|valor|que trae|que lleva|ingredientes|recomiendas|recomienda)\b/.test(normalizar(t))) return false;
    let { items, dudosos } = productosEnTexto(t);
    if (!items.length && !dudosos.length && compra) {
      const u = s.ultimaTarjeta;
      if (u && Date.now() - u.at < 30 * 60000 && /\b(una|uno|esa|ese|esta|este|la|lo|vender|vendes|venden|damela|mandamela|pidemela)\b/.test(normalizar(t)) && nombrePorId[u.id]) {
        const cant = /\b(dos|2)\b/.test(normalizar(t)) ? 2 : /\b(tres|3)\b/.test(normalizar(t)) ? 3 : 1;
        items = [{ id: u.id, nombre: nombrePorId[u.id], cantidad: cant, precio: null }];
      }
    }
    if (!items.length || !compra) return false;
    s.ultimaTarjeta = null;
    // ¿Ya está en el pedido? → "¿Es la misma o quieres otra más?" (no se suma sin preguntar).
    if (this.pedidoPendiente(from)) {
      const repetidos = items.filter((i) => (s.productos ?? []).some((x) => String(x.product_retailer_id) === String(i.id)));
      if (repetidos.length) { await this.preguntarDuplicado(from, t, items, repetidos); return true; }
    }
    // Precio de cada producto; los que no tienen precio conocido van en tarjeta (se agregan por el carrito).
    for (const i of items) if (!i.precio) i.precio = await this.precioDe(from, i.id, i.nombre);
    const sinPrecio = items.filter((i) => !i.precio);
    items = items.filter((i) => i.precio);
    if (!items.length) {
      const { tarjetas } = await buscarPlatos(from, t);
      if (!tarjetas.length) return false;
      await enviarTarjetas(from, tarjetas, t);
      return true;
    }
    const elecciones = this.eleccionesDe(t, items);
    if (elecciones.length) this.anotarObservaciones(from, elecciones);
    const product_items = items.map((i) => ({ product_retailer_id: i.id, quantity: i.cantidad, item_price: i.precio, currency: 'COP' }));
    if (this.pedidoPendiente(from)) s.modoCarrito = 'agregar';
    await this.recibirCarrito(from, { product_items });
    const pendientes = [...sinPrecio.map((i) => i.nombre), ...dudosos];
    if (pendientes.length) {
      const { tarjetas } = await buscarPlatos(from, pendientes[0]);
      if (tarjetas.length) {
        if (this.pedidoPendiente(from)) s.modoCarrito = 'agregar';
        await enviarTarjetas(from, tarjetas, pendientes[0], { cuerpo: '¿Cuál quieres de estas? 👇 Agrégala al carrito 🛒 y la sumo a tu pedido' });
      }
    }
    return true;
  }

  /** "Una hamburguesa con papas a la francesa": la parte "con…" como observación (si el plato la tiene). */
  eleccionesDe(t, items) {
    if (!tieneConector(t)) return [];
    const out = [];
    for (const i of items) {
      const m = String(t).match(/\b(s[oó]lo con|solamente con|pero con|que sea con|que venga con|con|en vez de|en lugar de)\b.*$/i);
      if (!m) continue;
      // ("una hamburguesa con una limonada" ya se separó en dos productos; lo que queda tras "con" es del plato.)
      const frase = fraseEleccion(t, '');
      if (frase && frase.split(/\s+/).length >= 2) out.push(`${i.nombre} ${frase}`);
    }
    return out;
  }

  /** "Ya tienes *Clasic Burger x1* en tu pedido. ¿Es la misma o quieres otra más?" */
  async preguntarDuplicado(to, t, items, repetidos) {
    const s = sesion(to);
    const actual = (id) => (s.productos ?? []).filter((p) => String(p.product_retailer_id) === String(id)).reduce((a, p) => a + (Number(p.quantity) || 0), 0);
    const obs = {};
    if (tieneConector(t)) for (const i of items) { const f = fraseEleccion(t, ''); if (f && /^(s[oó]lo |solamente |pero |que sea |que venga )?(con|sin|en vez|en lugar)\b/i.test(f)) obs[i.id] = f; }
    const dup = repetidos.map((i) => ({ id: i.id, nombre: i.nombre, cantidad: i.cantidad, actual: actual(i.id) }));
    s.dupPendiente = { items, dup, obs, at: Date.now() };
    const d0 = dup[0];
    const lista = dup.map((d) => `*${d.nombre} x${d.actual}*`).join(', ');
    const mas = d0.cantidad > 1 ? `*${d0.cantidad} más*` : '*otra más*';
    const nota = dup.filter((d) => obs[d.id]).map((d) => `\n\n📝 Si es la misma, le anoto a la cocina: *${d.nombre} ${obs[d.id]}*.`).join('');
    const botones = [
      { type: 'reply', reply: { id: 'dup_misma', title: 'Es la misma ✅' } },
      { type: 'reply', reply: { id: 'dup_otra', title: (d0.cantidad > 1 ? `Agregar ${d0.cantidad} más ➕` : 'Quiero otra más ➕').slice(0, 20) } },
    ];
    if (dup.length === 1 && d0.cantidad > d0.actual) botones.push({ type: 'reply', reply: { id: 'dup_total', title: `Que sean ${d0.cantidad} en total`.slice(0, 20) } });
    await whatsappService.sendInteractiveButtons(to, `Ya tienes ${lista} en tu pedido 🛒\n¿Es *la misma* o quieres ${mas}?${nota}`.slice(0, 1024), botones);
  }

  /** Respuesta a la pregunta del plato repetido: 'misma' | 'otra' | 'total'. */
  async resolverDuplicado(to, resp) {
    const s = sesion(to);
    const dp = s.dupPendiente;
    s.dupPendiente = null;
    if (!dp || !this.pedidoPendiente(to)) return whatsappService.sendMessage(to, SIN_PEDIDO);
    const esDup = (id) => dp.dup.some((d) => String(d.id) === String(id));
    const obs = [];
    const agregar = [];
    for (const i of dp.items) {
      const frase = dp.obs[i.id];
      if (!esDup(i.id)) { agregar.push(i); if (frase) obs.push(`${i.nombre} ${frase}`); continue; }
      if (resp === 'otra') { agregar.push(i); if (frase) obs.push(`${i.cantidad > 1 ? `Las ${i.cantidad}` : 'La'} ${i.nombre} adicional ${frase}`); }
      else if (frase) obs.push(`${i.nombre} ${frase}`);
    }
    if (obs.length) this.anotarObservaciones(to, obs);
    // Precio: el del pedido (vino del carrito) o el conocido.
    for (const i of agregar) if (!i.precio) i.precio = (s.productos ?? []).find((x) => String(x.product_retailer_id) === String(i.id))?.item_price ?? await this.precioDe(to, i.id, i.nombre);
    const aItem = (i) => ({ product_retailer_id: i.id, quantity: i.cantidad, item_price: i.precio, currency: 'COP' });
    if (resp === 'total') {
      const lista = (s.productos ?? []).map((p) => {
        const d = dp.dup.find((x) => String(x.id) === String(p.product_retailer_id));
        return d ? { ...p, quantity: d.cantidad } : { ...p };
      });
      return this.aplicarCarrito(to, [...lista, ...agregar.filter((i) => i.precio).map(aItem)], 'reemplazar');
    }
    const conPrecio = agregar.filter((i) => i.precio);
    if (conPrecio.length) { s.modoCarrito = 'agregar'; return this.recibirCarrito(to, { product_items: conPrecio.map(aItem) }); }
    if (obs.length) return this.responderObservacion(to, obs);
    if (s.pedido?.estado === 'datos') {
      await whatsappService.sendMessage(to, '👌 Listo, tu pedido sigue igual.');
      return this.menuPedido(to, { header: '¿Seguimos con tu pedido? 😊', body: 'Solo falta que llenes tus datos de entrega y pago. Toca *Pedido* 👇' });
    }
    return this.pedirConfirmacion(to, { intro: '👌 Listo, tu pedido sigue igual.\n\n' });
  }

  // ---------------------------------------------------------------------------
  //  v1.3 · Pedido sin el formulario (clientes que no abren el Flow), como BlackStationBot v3.12
  // ---------------------------------------------------------------------------
  //
  //  Confirmó el pedido → Flow → 1er recordatorio (Flow + "o respóndeme aquí" con lo que falte) →
  //  último recordatorio:
  //    · con nombre, entrega y pago → resumen con los datos + "Enviar así ✅ / Llenar formulario 📝" y
  //      "si en N min no lo llenas, lo enviamos así" → a los N min se envía solo;
  //    · si falta algo → se pide por el chat (botones de pago, "¿a nombre de quién?") y, apenas
  //      responde lo último, el pedido se envía.
  //  El celular sale del número de WhatsApp. Si después llena el formulario, no se repite la comanda.

  /** Datos del pedido como los manda el Flow, armados con lo que el cliente dijo en el chat. */
  datosSinFlow(to) {
    const s = sesion(to);
    const d = datosDe(to);
    const parcial = s.pedido?.flowParcial ?? {}; // si alcanzó a llenar la 1ª pantalla del formulario
    const entrega = esDomicilio(parcial) ? 'domicilio' : (parcial.address || parcial.paradonde) ? 'restaurante' : d.entrega;
    const data = {
      name: String(parcial.name || d.nombre || '').trim(),
      phone: String(parcial.phone || this.celularDe(to)).trim(), // v1.4: nunca el BSUID de un @usuario
      address: ['domicilio', 'restaurante'].includes(entrega) ? entrega : '',
      paradonde: ['domicilio', 'restaurante'].includes(entrega) ? entrega : '',
      pago: PAGOS.includes(parcial.pago) ? parcial.pago : PAGOS.includes(d.pago) ? d.pago : '',
      recomendacion: String(parcial.recomendacion || '').trim(),
      porChat: true,
    };
    if (entrega === 'domicilio' && d.direccion) data.direccion = d.direccion;
    return this.conObservaciones(to, data);
  }

  /**
   * Lo que falta para enviar el pedido sin el formulario: 'entrega' | 'direccion' | 'pago' | 'nombre' | 'celular'.
   * v1.4: a domicilio se pide la dirección (sin el Flow no hay otra forma de saberla) y, si el cliente
   * escribe con @usuario (sin número visible), el celular.
   */
  faltanSinFlow(to) {
    const d = this.datosSinFlow(to);
    return [!d.address && 'entrega', esDomicilio(d) && !d.direccion && 'direccion', !d.pago && 'pago', !d.name && 'nombre', !d.phone && 'celular'].filter(Boolean);
  }

  /** v1.4: celular del cliente: el que escribió en el chat o su número de WhatsApp ('' si escribe con @usuario / BSUID). */
  celularDe(to) {
    const d = datosDe(to);
    if (d.celular) return d.celular;
    const raw = String(to ?? '');
    const tel = telefonoLocal(raw);
    if (/[a-z.]/i.test(raw) || tel.length < 10 || tel.length > 15) return '';
    return tel;
  }

  /** Pregunta un dato por el chat (botones de entrega o pago; el nombre se escribe). */
  async pedirDatoSinFlow(to, dato, { intro = '' } = {}) {
    const p = sesion(to).pedido;
    if (p) p.pidiendo = dato;
    if (dato === 'entrega') return whatsappService.sendInteractiveButtons(to, `${intro}¿Tu pedido es para *domicilio* o para *recoger* en el restaurante?`.slice(0, 1024), BOTONES_ENTREGA.slice(0, 2));
    if (dato === 'pago') return whatsappService.sendInteractiveButtons(to, `${intro}¿Cómo vas a pagar? 💳`.slice(0, 1024), BOTONES_PAGO);
    if (dato === 'direccion') return whatsappService.sendMessage(to, `${intro}¿A qué *dirección* te lo llevamos? 📍 (con barrio o punto de referencia)`);
    if (dato === 'celular') return whatsappService.sendMessage(to, `${intro}¿A qué *número de celular* te podemos llamar para la entrega? 📱`);
    return whatsappService.sendMessage(to, `${intro}¿A nombre de quién va el pedido? ✍️`);
  }

  /** Último recordatorio (o pregunta repetida) sin el formulario. */
  async recordarSinFlow(to, { automatico = false, cierre = '' } = {}) {
    const p = sesion(to).pedido;
    const falta = this.faltanSinFlow(to)[0];
    const ante = `${automatico ? '⏰ ' : ''}Tu pedido sigue esperando 🛒\n\n`;
    if (falta) {
      const intro = config.USAR_FLOW_PEDIDO ? `${ante}Si prefieres no llenar el formulario, respóndeme aquí y envío tu pedido 😊\n\n` : ante;
      await this.pedirDatoSinFlow(to, falta, { intro });
      return;
    }
    // v1.4: sin el Flow, con los datos completos el pedido sale ya.
    if (!config.USAR_FLOW_PEDIDO) { await this.enviarPedidoSinFlow(to); return; }
    if (!automatico && !p?.pidiendo) return;
    const min = config.RECORDATORIO_PEDIDO_MIN;
    await whatsappService.sendInteractiveButtons(to, `${automatico ? '⏰ ' : ''}Aún no has llenado el formulario 📝. Tenemos estos datos:\n\n${this.textoDatosSinFlow(to)}\n\nSi en *${min} minutos* no llenas el formulario, enviamos tu pedido así a la cocina 👨‍🍳 (o toca *Enviar así* ahora).${cierre}`.slice(0, 1024), BOTONES_SIN_FLOW);
    if (automatico) this.programarEnvioAuto(to);
  }

  /** Resumen con los datos que se van a enviar. */
  textoDatosSinFlow(to) {
    const s = sesion(to);
    const d = this.datosSinFlow(to);
    const sub = Number(s.datosPedido?.monto || 0);
    const total = sub + valorDomicilio(d);
    return [
      `*Tu pedido* 🛒`, '', s.pedidoStr, '',
      `*Total: ${cop(total)}*${valorDomicilio(d) ? ` (con domicilio)` : ''}`,
      `👤 ${d.name}`,
      `📱 ${d.phone}`,
      esDomicilio(d) ? `🛵 A domicilio${d.direccion ? ` (${d.direccion})` : ''}` : '🏠 Recoges en el restaurante',
      `💳 ${TEXTO_PAGO[d.pago] ? `Pagas ${TEXTO_PAGO[d.pago]}` : d.pago}`,
      ...(d.recomendacion ? [`📝 ${d.recomendacion}`] : []),
    ].join('\n');
  }

  /** Respondió un dato por el chat: pregunta el siguiente o envía el pedido. */
  async completarSinFlow(to) {
    const p = sesion(to).pedido;
    if (!this.pedidoPendiente(to) || p?.estado !== 'datos') return this.recordarPedido(to);
    const falta = this.faltanSinFlow(to)[0];
    if (falta) return this.pedirDatoSinFlow(to, falta);
    return this.enviarPedidoSinFlow(to);
  }

  /** Envía el pedido con los datos del chat: Sheets, comanda en Loggro, aviso a NOTIFY_NUMBERS y cobro. */
  async enviarPedidoSinFlow(to, { automatico = false } = {}) {
    const s = sesion(to);
    const p = s.pedido;
    this.cancelarEnvioAuto(to);
    if (!this.pedidoPendiente(to) || p?.estado !== 'datos') return false;
    if (this.faltanSinFlow(to).length) { await this.completarSinFlow(to); return false; }
    if (!isWithinBusinessHours() && to !== '573161763710') {
      await whatsappService.sendMessage(to, `🌙 Ya cerramos y tu pedido no alcanzó a enviarse a la cocina 😔. Recibimos pedidos ${negocio.horarioTexto()}.`);
      return false;
    }
    const data = this.datosSinFlow(to);
    const resumen = this.textoDatosSinFlow(to);
    s.datosPedido = { ...(s.datosPedido ?? {}), datos: data };
    this.completeHiring(s.pedidoStr, data, to);  // Google Sheets
    this.completeOrder(s.productos, data);        // comanda en Loggro
    this.pedidoEnviado(to, data);
    s.pedido.porChat = true;
    console.log(`[pedido] ${to}: enviado sin formulario (${automatico ? 'automático' : 'respondió por el chat'})`);
    await whatsappService.sendMessage(to, `✅ ${automatico ? 'Como no llenaste el formulario, enviamos' : 'Listo, enviamos'} tu pedido a la cocina con estos datos:\n\n${resumen}`.slice(0, 4096));
    await this.respFlow(to, 'SUMMARY', s.datosPedido, s.pedidoStr); // domicilio, aviso al negocio y cuentas
    return true;
  }

  /** "Si en N minutos no lo llenas, lo enviamos así". */
  programarEnvioAuto(to) {
    this.cancelarEnvioAuto(to);
    const p = obtenerSesion(to)?.pedido;
    if (!p) return;
    const t = setTimeout(() => {
      autoEnvios.delete(to);
      if (obtenerSesion(to)?.pedido !== p) return; // cambió el pedido
      this.enviarPedidoSinFlow(to, { automatico: true }).catch((error) => {
        console.error('[pedido] no se pudo enviar el pedido sin formulario:', error.message);
        reportarFalla(error, { to, step: 'enviar el pedido sin formulario' });
      });
    }, config.RECORDATORIO_PEDIDO_MIN * 60 * 1000);
    t.unref?.();
    autoEnvios.set(to, t);
  }

  cancelarEnvioAuto(to) {
    clearTimeout(autoEnvios.get(to));
    autoEnvios.delete(to);
  }

  // ===========================================================================
  //  v1.3 · Confirmación por texto y lista de cartas una sola vez por turno
  // ===========================================================================

  /**
   * "confirmo", "así está bien", "envíalo", "hagan el pedido"… (pedidoTexto.esConfirmacion).
   * Con el pedido pendiente se envía YA sin el formulario (Sheets, Loggro, aviso al negocio y cobro)
   * con lo que el cliente dio en el chat: entrega, dirección si es domicilio, pago y nombre (del perfil
   * de WhatsApp o escrito); el celular sale de su número. Si falta algo, se le pide aquí mismo y el
   * pedido sale apenas lo responda. Nunca pasa por la IA (antes la IA contestaba "¡Pedido confirmado!"
   * sin que el pedido llegara a la cocina).
   */
  async confirmarPorTexto(to, t) {
    const s = sesion(to);
    const p = s.pedido;
    if (!this.pedidoPendiente(to)) {
      const enviado = p?.estado === 'enviado' && Date.now() - (p.ultimoAt ?? p.enviadoAt ?? 0) < 3 * 3600 * 1000;
      await whatsappService.sendMessage(to, enviado
        ? `Tu pedido ya está en la cocina 👨‍🍳✅\n\n${s.pedidoStr}`
        : 'Aún no tengo un pedido tuyo para confirmar 🤔. Escríbeme qué quieres pedir (ej.: _3 tacos de birria y una michelada_) o envía tu carrito 🛒 😊');
      return true;
    }
    // Lo que venga en el mismo mensaje: "confirmo, pago en efectivo", "confirmo, sin cebolla".
    const anotados = datosEnTexto(t);
    if (Object.keys(anotados).length) recordar(to, anotados);
    const { observaciones } = observacionesEnTexto(t);
    if (observaciones.length) this.anotarObservaciones(to, observaciones);
    recordar(to, { obsListas: true }); // confirmar = no hay más observaciones
    this.cancelarEnvioAuto(to);
    if (!config.PEDIDO_SIN_FLOW && config.USAR_FLOW_PEDIDO) {
      // Sin el envío por chat: como el botón "Confirmar pedido" (se abre el formulario).
      if (p.estado === 'confirmar' && p.paso !== 'confirmar') return this.pedirConfirmacion(to);
      return p.estado === 'confirmar' ? this.confirmarPedido(to) : this.menuPedido(to);
    }
    p.estado = 'datos';
    p.porTexto = true;
    const faltan = this.faltanSinFlow(to);
    if (faltan.length) {
      const NOMBRES = { entrega: 'si es a domicilio o para recoger', direccion: 'la dirección', pago: 'cómo vas a pagar', nombre: 'tu nombre', celular: 'tu número de celular' };
      const lista = faltan.map((f) => NOMBRES[f]);
      const texto = lista.length > 1 ? `${lista.slice(0, -1).join(', ')} y ${lista.at(-1)}` : lista[0];
      await this.pedirDatoSinFlow(to, faltan[0], { intro: `¡Perfecto! 👌 Para enviar tu pedido a la cocina solo me falta saber ${texto}.\n\n` });
      this.programarRecordatorio(to);
      return true;
    }
    await this.enviarPedidoSinFlow(to);
    return true;
  }

  /** v3.11: ¿ya vio la carta completa en este turno? (la primera vez la marca como vista y responde false). */
  menuYaVisto(to) {
    const s = sesion(to);
    const turno = turnoActual() ?? 'fuera';
    if (s.menuTurno === turno) return true;
    s.menuTurno = turno;
    return false;
  }

  /**
   * v1.3: "Pedir" (botón o texto) y "carta" sin PDF. La lista de cartas sale una sola vez por turno, como la bienvenida;
   * las siguientes veces no se repite (el cliente se perdía de su pedido): se le pregunta qué más quiere.
   */
  async menuPrincipal(to) {
    if (!this.menuYaVisto(to)) return this.menuCartas(to);
    return this.ofrecerMas(to);
  }

  /**
   * v3.11: "¿Qué más quieres agregar?" sin repetir la carta completa. El cliente escribe lo que quiere
   * ("una gaseosa", "unas papas") y ve solo esas opciones (carrusel o la carta de esa categoría).
   */
  async ofrecerMas(to) {
    const s = sesion(to);
    const pendiente = this.pedidoPendiente(to);
    if (pendiente) s.modoCarrito = 'agregar'; // el próximo carrito se suma
    const texto = pendiente
      ? `*Tu pedido* 🛒\n\n${s.pedidoStr}\n\n¿Qué más quieres agregar? ✍️ Escríbemelo (ej.: _una michelada_, _unos tacos de birria_) y te muestro las opciones, o envía el carrito 🛒: lo sumo a tu pedido.`
      : '¿Qué se te antoja? 😋 Escríbeme el plato o lo que buscas (ej.: _tacos_, _quesabirria_, _una michelada_) y te muestro las opciones.';
    const botones = [{ type: 'reply', reply: { id: 'si', title: 'Bebidas y postres' } }];
    botones.push(pendiente
      ? { type: 'reply', reply: { id: 'ped_seguir', title: 'Seguir con mi pedido' } }
      : { type: 'reply', reply: { id: 'ver_carta', title: 'Ver la carta 📄' } });
    await whatsappService.sendInteractiveButtons(to, texto.slice(0, 1024), botones);
  }

  /** flow.js (pantalla DETAILS): lo que alcanzó a llenar, por si no confirma el resumen. */
  flowParcial(numero, data) {
    const p = obtenerSesion(numero)?.pedido;
    if (p && p.estado === 'datos' && data) p.flowParcial = { ...data };
  }

  /** flow.js (pantalla SUMMARY): ¿el pedido ya se envió por el chat? Entonces no se repite la comanda. */
  flowTardio(numero) {
    const p = obtenerSesion(numero)?.pedido;
    if (!p?.porChat || p.estado !== 'enviado') return false;
    p.flowTardio = true;
    return true;
  }

  /** "Me llamo Ana María", "a nombre de Roger" → "Ana María" / "Roger" (o '' si no parece un nombre). */
  nombreEnTexto(texto) {
    let t = nombreLimpio(String(texto ?? '').replace(/^(hola|buenas)[,!.\s]*/i, ''));
    t = t.replace(/^(me llamo|mi nombre es|soy|a nombre de|al nombre de|nombre|es para|para)\s+/i, '').trim();
    const n = normalizar(t);
    const palabras = n.split(/\s+/).filter(Boolean);
    if (!palabras.length || palabras.length > 5 || n.length > 40) return '';
    if (/[¿?]/.test(String(texto)) || /^(cuanto|cuanta|que|como|donde|cuando|cual|por que|porque|a que|hay|tienen|y el)\b/.test(n)) return '';
    if (/\d/.test(t) || esConfirmacion(t, { debil: true }) || sinObservaciones(t) || esCancelar(t) || esCortesia(t) || esCompra(t) || Object.keys(datosEnTexto(t)).length) return '';
    if (/^(si|no|ok|listo|gracias|hola|buenas|buenos dias|buenas tardes|buenas noches|domicilio|recoger|efectivo|transferencia|nequi|pse|cancelar|asesor|menu|carta|pedido)$/.test(n)) return '';
    return t.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  }

  /** Programa el próximo recordatorio (o lo cancela si ya no hace falta). */
  programarRecordatorio(to) {
    clearTimeout(temporizadores.get(to));
    temporizadores.delete(to);
    const s = obtenerSesion(to);
    if (!this.pedidoPendiente(to) || (s.pedido.recordatorios ?? 0) >= config.RECORDATORIO_PEDIDO_MAX) return;
    const t = setTimeout(() => {
      temporizadores.delete(to);
      this.recordarPedido(to, { automatico: true }).catch((error) => {
        console.error('[pedido] no se pudo enviar el recordatorio:', error.message);
        reportarFalla(error, { to, step: 'recordatorio del pedido pendiente' });
      });
    }, config.RECORDATORIO_PEDIDO_MIN * 60 * 1000);
    t.unref?.();
    temporizadores.set(to, t);
  }

  /** El cliente escribió: el recordatorio se cuenta desde ahora (no se le interrumpe mientras habla). */
  tocarSeguimiento(to) {
    if (temporizadores.has(to)) this.programarRecordatorio(to);
  }
}

export default new MessageHandler();
