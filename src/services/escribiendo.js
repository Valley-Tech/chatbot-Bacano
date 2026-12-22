/**
 * "Escribiendo…" — la conversación se siente humana.
 *
 * Antes de cada respuesta al cliente, WhatsApp le muestra la nube con los tres puntos (indicador de
 * escritura de la Cloud API) y el bot espera según el largo de lo que va a decir:
 *
 *    hasta 50 caracteres ........ 2 s   ("¡Con gusto! 😊", botones cortos, tarjetas)
 *    de 51 a 120 caracteres ..... 5 s   (bienvenida, "Listo, anoté…", preguntas del pedido)
 *    más de 120 caracteres ...... 8 s   (resumen del pedido, respuestas de la IA, cuentas)
 *    mensaje de ausencia ........ máx. 3 s (fuera del horario, sin importar el largo)
 *
 * Reglas para que no se vuelva lento:
 *  · Solo en la RESPUESTA a un mensaje del cliente (un "turno" de hasta 2 min). Recordatorios automáticos,
 *    avisos al negocio (NOTIFY_NUMBERS), plantillas y marcas de leído salen sin pausa.
 *  · Lo que el bot ya tardó pensando (IA, búsqueda de platos) se descuenta de la pausa del primer mensaje.
 *  · Un turno espera como máximo ESCRIBIENDO_MAX_TURNO_MS en total (15 s): si la respuesta tiene varios
 *    mensajes (bienvenida + botones, resumen + cuentas), los últimos salen sin pausa extra.
 *  · Los mensajes a un mismo cliente salen en fila, en el orden en que el bot los pidió.
 *
 * El indicador (los tres puntos) se pide directo a Meta con API_TOKEN y el número del bot (BUSINESS_PHONE o
 * CRM_PHONE_NUMBER_ID), también en modo gateway. Sin token, solo se hace la pausa. Además marca como leído
 * el mensaje del cliente (los dos checks azules) apenas llega.
 *
 * Variables (todas opcionales):
 *   ESCRIBIENDO=true                 false = sin indicador ni pausas (como antes)
 *   ESCRIBIENDO_MS=2000,5000,8000    pausas para corto / mediano / largo
 *   ESCRIBIENDO_LIMITES=50,120       caracteres que separan corto, mediano y largo
 *   ESCRIBIENDO_AUSENCIA_MS=3000     tope del mensaje de ausencia
 *   ESCRIBIENDO_MAX_TURNO_MS=15000   tope de espera de una respuesta completa
 */
import axios from 'axios';
import config from '../config/env.js';

const num = (v, def) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Number(v) : def);
const lista = (v, def) => (v ? String(v).split(',').map((x) => num(x, NaN)) : def).map((x, i) => (Number.isFinite(x) ? x : def[i]));

const ACTIVO = !/^(0|false|no)$/i.test(process.env.ESCRIBIENDO ?? 'true');
const [MS_CORTO, MS_MEDIO, MS_LARGO] = lista(process.env.ESCRIBIENDO_MS, [2000, 5000, 8000]);
const [LIM_CORTO, LIM_MEDIO] = lista(process.env.ESCRIBIENDO_LIMITES, [50, 120]);
const MS_AUSENCIA = num(process.env.ESCRIBIENDO_AUSENCIA_MS, 3000);
const MAX_TURNO = num(process.env.ESCRIBIENDO_MAX_TURNO_MS, 15000);
const VIGENCIA_TURNO = 2 * 60 * 1000;
const INDICADOR_DURA = 20 * 1000; // WhatsApp lo quita a los 25 s: se renueva antes

/** Mensajes del cliente que no esperan respuesta (no se muestra "escribiendo…"). */
const SIN_RESPUESTA = new Set(['reaction', 'system', 'unsupported', 'request_welcome', 'errors']);

const turnos = new Map(); // número → { messageId, inicio, ultimo, esperado, ausencia, indicadorAt }
const colas = new Map();  // número → promesa del último envío (orden garantizado)
let avisoSinToken = false;

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/** Largo que el cliente ve: texto, encabezado, pie, botones y pie de foto (emojis cuentan 1). */
export function textoVisible(data) {
  const i = data?.interactive;
  const partes = [
    data?.text?.body,
    i?.header?.text, i?.body?.text, i?.footer?.text,
    ...(i?.action?.buttons ?? []).map((b) => b?.reply?.title),
    i?.action?.button, // "Ver cartas" en las listas
    i?.action?.parameters?.flow_cta,
    data?.image?.caption, data?.document?.caption, data?.video?.caption,
    data?.location?.name, data?.location?.address,
  ];
  return [...partes.filter(Boolean).join(' ')].length;
}

/** Pausa según el largo: 2 s (≤50), 5 s (51–120), 8 s (>120); ausencia: máx. 3 s. */
export function pausaPara(caracteres, { ausencia = false } = {}) {
  const ms = caracteres <= LIM_CORTO ? MS_CORTO : caracteres <= LIM_MEDIO ? MS_MEDIO : MS_LARGO;
  return ausencia ? Math.min(ms, MS_AUSENCIA) : ms;
}

/** Tres puntos en el chat del cliente (y su mensaje queda leído). Nunca frena ni rompe el envío. */
function indicador(t) {
  if (!t?.messageId || !/^wamid\./.test(String(t.messageId))) return;
  const telefono = config.BUSINESS_PHONE || process.env.CRM_PHONE_NUMBER_ID;
  if (!config.API_TOKEN || !telefono) {
    if (!avisoSinToken) { avisoSinToken = true; console.warn('[escribiendo] sin API_TOKEN o BUSINESS_PHONE: se hacen las pausas, pero WhatsApp no muestra "escribiendo…"'); }
    return;
  }
  if (Date.now() - (t.indicadorAt ?? 0) < INDICADOR_DURA) return; // ya se ve
  t.indicadorAt = Date.now();
  const url = `${config.BASE_URL || 'https://graph.facebook.com'}/${config.API_VERSION || 'v21.0'}/${telefono}/messages`;
  axios.post(url, { messaging_product: 'whatsapp', status: 'read', message_id: t.messageId, typing_indicator: { type: 'text' } },
    { headers: { Authorization: `Bearer ${config.API_TOKEN}` }, timeout: 8000 })
    .catch((e) => console.warn('[escribiendo] Meta no mostró el indicador:', e.response?.data?.error?.message ?? e.message));
}

/** Llegó un mensaje del cliente: empieza su turno y se muestra "escribiendo…" mientras el bot piensa. */
export function inicioDeTurno(numero, messageId, tipo) {
  if (!ACTIVO || !numero || SIN_RESPUESTA.has(tipo)) return;
  const t = { messageId, inicio: Date.now(), ultimo: Date.now(), esperado: 0, ausencia: false, indicadorAt: 0 };
  turnos.set(String(numero), t);
  indicador(t);
}

/** Fuera del horario: la respuesta de este turno es el mensaje de ausencia (pausa máx. 3 s). */
export function marcarAusencia(numero) {
  const t = turnos.get(String(numero));
  if (t) t.ausencia = true;
}

function turnoDe(data) {
  if (!ACTIVO || !data?.to || data.status || data.type === 'template' || data.type === 'reaction') return null;
  const t = turnos.get(String(data.to));
  return t && Date.now() - t.inicio <= VIGENCIA_TURNO ? t : null;
}

/**
 * Envuelve un envío a Meta / al CRM: espera la pausa del turno con "escribiendo…" y envía, en fila por
 * cliente. Fuera de un turno (recordatorios, avisos, plantillas) envía de una vez.
 */
export function conEscribiendo(data, enviar) {
  const to = data?.to ? String(data.to) : null;
  if (!ACTIVO || !to || data.status) return enviar();
  const tarea = async () => {
    const t = turnoDe(data);
    if (t) {
      let ms = pausaPara(textoVisible(data), { ausencia: t.ausencia });
      ms -= Date.now() - t.ultimo;                          // lo que ya tardó pensando cuenta
      ms = Math.min(ms, Math.max(0, MAX_TURNO - t.esperado)); // tope del turno
      if (ms > 0) {
        indicador(t);
        await dormir(ms);
        t.esperado += ms;
      }
    }
    try {
      return await enviar();
    } finally {
      if (t) { t.ultimo = Date.now(); t.indicadorAt = 0; } // el mensaje quita los tres puntos
    }
  };
  const anterior = colas.get(to) ?? Promise.resolve();
  const actual = anterior.catch(() => {}).then(tarea);
  const fin = actual.catch(() => {});
  colas.set(to, fin);
  fin.then(() => { if (colas.get(to) === fin) colas.delete(to); });
  return actual;
}
