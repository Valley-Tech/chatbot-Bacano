/**
 * Búsqueda de platos con IA (v3.5) — como MerkCentro24, pero con tarjetas.
 *
 * El cliente escribe "me regalas 3 tacos de birria", "una hamburgesa", "tienen
 * micheladas?" y el bot le muestra los platos en TARJETAS del catálogo:
 *   · 1 plato   → tarjeta de producto (single product)
 *   · 2 a 10    → carrusel de productos (se desliza; cada tarjeta con "Ver")
 *   · más de 10 → lista de productos con carrito (product_list)
 *
 * Cómo encuentra los platos:
 *   1. La IA del CRM (Gemini o Claude, la misma de Chatbots → IA y conocimiento)
 *      entiende la frase y devuelve los IDs reales del catálogo
 *      (POST /api/v1/bot/ai/products/search; lista "docs/productos-crm-bacano.csv").
 *   2. Si la IA no está disponible, una búsqueda local con tolerancia a errores
 *      de escritura ("piza", "hamburgesa", "salchipapas").
 *   3. Variantes de Meta: una tarjeta por plato ("Hamburguesas": sencilla, especial,
 *      chingona… se eligen dentro de la tarjeta). Si el cliente nombró una
 *      variante ("hamburguesa chingona"), la tarjeta abre esa variante.
 *   4. Familia: si el cliente pidió algo genérico que es el nombre de una sección
 *      ("helados"), se agregan los platos de esa sección después de los que pidió.
 */
import { product_names, precios, CATALOGOS, grupoPorId, tituloGrupo } from '../data/catalogo.js';
import config from '../config/env.js';
import sendToWhatsApp from './httpRequest/sendToWhatsApp.js';
import { searchProducts } from './crmAdapter.js';
import { normalizar, cantidadPedida } from './conversacion.js';
import { tieneFoto, asegurarFotos } from './fotosCatalogo.js';
import negocio from '../config/negocio.js';

const MAX_CARRUSEL = 10;
const MAX_LISTA = 30;

// ---------------------------------------------------------------------------
//  Índice del catálogo
// ---------------------------------------------------------------------------

/** "salchipapas" → "salchipapa", "patacones" → "patacon". */
const raiz = (w) => (w.length > 5 && w.endsWith('ones') ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);
const palabras = (t) => normalizar(t).replace(/[^a-z0-9ñ ]/g, ' ').split(' ').filter((w) => w.length >= 2).map(raiz);

// Palabras de la frase del cliente que no dicen qué plato quiere.
const STOP = new Set(['quiero', 'quisiera', 'regala', 'regalas', 'regalan', 'regalame', 'dame', 'deme', 'mandame', 'manda', 'manden', 'traeme', 'necesito', 'busco', 'me', 'nos', 'una', 'uno', 'un', 'el', 'la', 'lo', 'los', 'la', 'de', 'del', 'por', 'favor', 'porfa', 'porfavor', 'para', 'con', 'sin', 'que', 'tiene', 'tienen', 'hay', 'venden', 'vende', 'algo', 'y', 'o', 'a', 'al', 'en', 'mi', 'tu', 'su', 'pedir', 'pedido', 'comprar', 'precio', 'cuanto', 'cuesta', 'vale', 'valen', 'como', 'esta', 'estan', 'otra', 'otro', 'mas', 'tambien', 'si', 'no', 'hola', 'buena', 'buenas', 'noche', 'tarde', 'dia', 'gracia', 'domicilio', 'llevar', 'aqui', 'alla', 'pa', 'ponme', 'pon', 'agrega', 'agregame', 'ahora', 'tienes', 'q', 'x',
  // Palabras comunes que se parecen a platos ("pero" ≈ "perro", "vamos" ≈ "vaso").
  'pero', 'vamo', 'vaya', 'entre', 'nosotro', 'podemo', 'puedo', 'resto', 'todo', 'nada', 'bien', 'solo', 'ahi', 'aca', 'listo', 'ya', 'pague', 'pagar', 'hablar', 'alguien', 'comer', 'ir', 'voy', 'van', 'va', 'llega', 'cuando', 'donde', 'yo', 'usted', 'ustede', 'senor', 'senora', 'amigo', 'bueno', 'mejor', 'hacer', 'favor', 'mismo', 'misma', 'ese', 'esa', 'eso', 'este', 'esto', 'cual', 'quien', 'porque', 'pue', 'entonce', 'gracia', 'gracias', 'ok', 'vale']);
// Palabras de los nombres que, solas, no identifican un plato.
const GENERICAS = new Set(['porcion', 'porcione', 'personal', 'mediana', 'mediano', 'grande', 'pequena', 'pequeno', 'familiar', 'sencillo', 'sencilla', 'especial', 'doble', 'mixto', 'mixta', 'tradicional', 'super', 'casa', 'agua', 'leche', 'litro', 'ml', 'lt', 'oz', 'und', 'unidad', 'borde', 'queso']);

function construirIndice() {
  const porId = new Map();
  for (const [key, carta] of Object.entries(CATALOGOS)) {
    for (const s of carta.sections) {
      for (const nombre of s.productos) {
        const id = product_names[nombre];
        if (!id || porId.has(id)) continue;
        porId.set(id, { id, nombre, precio: precios[nombre] ?? null, carta: key, seccion: `${key}|${s.title}`, tituloSeccion: s.title, marca: carta.marca });
      }
    }
  }
  // Productos del catálogo de Meta que no están en ninguna carta (p. ej. recién agregados).
  for (const [nombre, id] of Object.entries(product_names)) {
    if (!porId.has(id)) porId.set(id, { id, nombre, precio: precios[nombre] ?? null, carta: null, seccion: `otros|${nombre}`, tituloSeccion: '', marca: '' });
  }
  for (const e of porId.values()) {
    e.grupo = grupoPorId[e.id] ?? null;
    e.tituloGrupo = e.grupo ? tituloGrupo[e.grupo] ?? null : null;
    const ws = [...palabras(e.nombre), ...palabras(e.tituloGrupo ?? '')];
    // También las palabras pegadas: "Coca-Cola" → "cocacola", "Salchi Papa" → "salchipapa".
    const juntas = palabras(e.nombre).filter((w) => w.length >= 3 && !STOP.has(w)).flatMap((w, i, a) => (i ? [raiz(a[i - 1] + w)] : []));
    e.palabras = [...new Set([...ws, ...juntas])];
    e.palabrasSeccion = palabras(e.tituloSeccion);
  }
  return porId;
}
const INDICE = construirIndice();

// ---------------------------------------------------------------------------
//  Búsqueda local (respaldo de la IA) y detección de "habla de un plato"
// ---------------------------------------------------------------------------

function distancia(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** Puntaje de una palabra del cliente contra las palabras de un plato. */
function puntaje(t, ws) {
  let best = 0;
  for (const w of ws) {
    if (w === t) return 3;
    if (t.length >= 4 && (w.startsWith(t) || (t.length >= 5 && w.includes(t)))) best = Math.max(best, 2);
    else if (w.length >= 4 && t.includes(w)) best = Math.max(best, 1.5);           // "cocacola" ⊃ "coca"
    else if (t.length >= 5 && distancia(t, w) <= (t.length >= 8 ? 2 : 1)) best = Math.max(best, 2); // "hamburgesa", "salchipaa"
    else if (t.length === 4 && w.length === 5 && t[0] === w[0] && distancia(t, w) === 1) best = Math.max(best, 2); // "piza" → "pizza"
  }
  return best;
}

// v3.6: sinónimos — cómo lo escribe el cliente → cómo se llama en la carta.
// v1.1 (Bacano): con los nombres del JSON de Loggro (tacos, birria, dorilocos, micheladas…).
const SINONIMOS_BASE = {
  hamburguesa: ['burger'], burger: ['hamburguesa'], hamburgesa: ['burger', 'hamburguesa'], hamburguesita: ['hamburguesa'],
  taquito: ['taco'], tako: ['taco'], tacos: ['taco'],
  birria: ['quesabirria', 'birriamen'], quesa: ['quesabirria'], ramen: ['birriamen'],
  burro: ['burrito'], burritos: ['burrito'],
  dorito: ['doriloco'], dorilokos: ['doriloco'], doriloquito: ['doriloco'],
  salchi: ['salchipapa'], salchipapita: ['salchipapa'], papas: ['salchipapa'],
  carne: ['asada', 'punta', 'lomo'], churrasco: ['punta', 'lomo'],
  helad: ['helado'], heladito: ['helado'], nieve: ['helado'], cono: ['cono'], barquillo: ['cono'],
  banano: ['banana'], chamoy: ['chamoyada', 'helamoyado'], gomas: ['gomita'], gomita: ['gomita'],
  batido: ['malteada'], milkshake: ['malteada'], malteda: ['malteada'], merengada: ['malteada'],
  frape: ['frappe'], frapé: ['frappe'], smoothy: ['smoothie'], esmuti: ['smoothie'], cereza: ['cerezada'],
  chelada: ['michelada'], michelada: ['michelada'], mixelada: ['michelada'],
  gaseosa: ['coca', 'cocacola', 'ginger'], refresco: ['coca', 'cocacola', 'ginger'], cola: ['coca'], coca: ['coca'],
  raspao: ['raspado'], granizado: ['raspado'], jamaica: ['jamaica'],
  cuatro: ['quatro'], kuatro: ['quatro'], toronja: ['quatro'], postobon: ['postobon'], paleta: ['paleta', 'mexipaleta'], paletas: ['paleta', 'mexipaleta'],
};
const SINONIMOS = new Map(Object.entries(SINONIMOS_BASE).map(([k, v]) => [raiz(normalizar(k)), v.map((w) => raiz(normalizar(w)))]));
const alternativas = (t) => [t, ...(SINONIMOS.get(t) ?? [])];
/** Puntaje de la palabra del cliente o de sus sinónimos. */
const puntajeSin = (t, ws) => Math.max(...alternativas(t).map((a) => puntaje(a, ws)));

export function terminos(texto) {
  return palabras(texto).filter((w) => !STOP.has(w) && !/^\d+$/.test(w));
}

/** Búsqueda sin IA: [{ e, score }] ordenado de mejor a peor. */
export function buscarLocal(texto) {
  const ts = terminos(texto);
  if (!ts.length) return [];
  const res = [];
  // v1.1: la sección de la carta solo cuenta para las palabras que NO están en ningún nombre.
  // "tacos" está en "Tacos de Birria" → no trae los burritos ni los dorilocos de "Tacos y antojitos";
  // "salchipapa" no trae las hamburguesas de "Salchipapas y burgers"; "jugo" no trae los frappés.
  const enNombres = new Set(ts.filter((t) => [...INDICE.values()].some((e) => puntajeSin(t, e.palabras) >= 2)));
  const frase = palabras(texto).filter((w) => !STOP.has(w)).join(' ');
  for (const e of INDICE.values()) {
    let score = 0;
    let especifico = false;
    let directo = 0; // palabras que coinciden tal cual (sin sinónimo): "hamburguesas" → primero las "Hamburguesa…"
    for (const t of ts) {
      if (puntaje(t, e.palabras) >= 2) directo += 1;
      // La sección de la carta ("Postres y botanas") cuenta un poco menos que el nombre del plato.
      const p = Math.max(puntajeSin(t, e.palabras), enNombres.has(t) ? 0 : 0.8 * puntajeSin(t, e.palabrasSeccion));
      if (p > 0) { score += p; if (!GENERICAS.has(t)) especifico = true; }
    }
    // "agua" es genérica, pero si es el nombre completo del producto ("Agua"), es ese producto.
    if (score > 0 && !especifico && frase && palabras(e.nombre).join(' ') === frase) especifico = true;
    if (score > 0 && especifico) res.push({ e, score, directo });
  }
  if (!res.length) return [];
  res.sort((a, b) => b.score - a.score || b.directo - a.directo || (a.e.precio ?? 0) - (b.e.precio ?? 0));
  const tope = res[0].score;
  // Si un plato ganó solo ("hamburguesa ranchera"), no se suman los que solo coinciden por sinónimo
  // ("Patacón Burger Ranchero"). Si hay empate ("hamburguesas"), se dejan todas las opciones.
  const empate = res.filter((r) => r.score >= tope - 0.01).length >= 2;
  return res.filter((r) => r.score >= Math.max(2, tope * 0.7) && (empate || r.directo >= res[0].directo));
}

// Palabras que nombran un TIPO de plato (primera palabra de cada nombre, grupo o sección de la carta):
// "salchipapa", "pizza", "hamburguesa", "jugo"… Un ingrediente solo ("pollo", "queso") no basta.
// v1.1: más los tipos de plato de Bacano que no son la primera palabra del nombre ("cerezada",
// "smoothie", "split") y cómo los llama la gente ("taquitos", "doritos locos", "chelada").
const PALABRAS_PLATO = ['cerezada', 'smoothie', 'split', 'birria', 'quesabirria', 'birriamen', 'nachos', 'dorilocos', 'chamoyada', 'helamoyado', 'botanas', 'gomitas', 'raspado', 'soda', 'michelada', 'frappe', 'cono', 'copa', 'brownie', 'nevado', 'picada', 'asado', 'pechuga', 'lomo', 'taquito', 'doritos', 'chelada', 'gaseosa', 'refresco', 'coca', 'cocacola', 'quatro', 'toronja', 'postobon', 'paleta', 'mexipaleta'];
const PLATOS = new Set([
  ...[...INDICE.values()].flatMap((e) => [palabras(e.nombre)[0], palabras(e.tituloGrupo ?? '')[0], palabras(e.tituloSeccion)[0]]),
  ...PALABRAS_PLATO.flatMap(palabras),
].filter((w) => w && w.length >= 3 && !GENERICAS.has(w) && !STOP.has(w)));
const INTENCION = /\b(quiero|quisiera|regala|regalas|regalame|regalen|dame|deme|me das|me da|manda|mandame|manden|traeme|tienen|tiene|hay|venden|pedir|ordenar|antojo|una|un|uno|dos|tres|cuatro|cinco|\d+)\b/;

/**
 * ¿El mensaje pide (o pregunta por) un plato o bebida de la carta?
 * "me regalas 3 salchipapas", "una piza", "tienen micheladas?" → sí.
 * "y el resto del pollo", "vamos a ir allá", "pero pequeño" → no (va a la IA).
 */
export function hablaDePlatos(texto) {
  const res = buscarLocal(texto);
  if (!res.length) return false;
  const ts = terminos(texto);
  // "agua", "ginger": el mensaje es el nombre completo de un producto.
  const frase = palabras(texto).filter((w) => !STOP.has(w)).join(' ');
  if (frase && res.some((r) => palabras(r.e.nombre).join(' ') === frase)) return true;
  if (ts.some((t) => puntajeSin(t, [...PLATOS]) >= 2)) return true;
  return INTENCION.test(normalizar(texto));
}

// ---------------------------------------------------------------------------
//  De productos a tarjetas
// ---------------------------------------------------------------------------

/**
 * Agrupa los productos encontrados en tarjetas (una por plato) y, si la búsqueda
 * fue genérica, agrega la familia (misma sección de la carta).
 */
export function armarTarjetas(ids, texto) {
  return armar(ids, texto).tarjetas;
}

/**
 * v3.5.3: solo productos con FOTO VÁLIDA en el catálogo de Meta (fotosCatalogo.js).
 * Un producto sin foto no aparece en WhatsApp y hace fallar el carrusel (#131009).
 * Devuelve { tarjetas, sinFoto } — sinFoto: platos que el cliente pidió y aún no tienen foto.
 */
function armar(ids, texto) {
  const encontrados = ids.map((id) => INDICE.get(id)).filter(Boolean);
  if (!encontrados.length) return { tarjetas: [], sinFoto: [] };
  const clave = (e) => (config.VARIANTES_META && e.grupo ? `g:${e.grupo}` : `p:${e.id}`);

  const tarjetas = new Map(); // clave → { ids:[], e }
  const agregar = (e, principal) => {
    const k = clave(e);
    const t = tarjetas.get(k) ?? { clave: k, ids: [], principal, seccion: e.seccion };
    if (!t.ids.includes(e.id)) t.ids.push(e.id);
    tarjetas.set(k, t);
  };
  for (const e of encontrados) agregar(e, true);

  // Familia: "salchipapa" ≈ sección "Salchipapas" → también choripapa, pollipapa, salchiplátano…
  const ts = terminos(texto);
  const secciones = new Set([...tarjetas.values()].map((t) => t.seccion));
  if (secciones.size === 1) {
    const [seccion] = secciones;
    const hermanos = [...INDICE.values()].filter((e) => e.seccion === seccion);
    // Genérica = todo lo que escribió el cliente es el nombre de la sección ("salchipapas"),
    // no un plato concreto ("salchipapa mixta", "jugo de mora").
    // v3.6: y además el título de la sección no tiene otras palabras: "malteadas" no trae los postres
    // de "POSTRES y MALTEADAS", pero "salchipapas" sí trae la sección "Salchipapas" completa.
    const ps = hermanos[0]?.palabrasSeccion ?? [];
    const generica = ts.length > 0 && ts.every((t) => puntajeSin(t, ps) >= 2) && ps.every((w) => ts.some((t) => puntajeSin(t, [w]) >= 2));
    const tarjetasSeccion = new Set(hermanos.map(clave));
    if (generica && tarjetasSeccion.size <= MAX_CARRUSEL) for (const e of hermanos) if (!tarjetas.has(clave(e))) agregar(e, false);
  }

  // Producto que abre cada tarjeta: la variante que pidió (o la más económica de las encontradas),
  // siempre una CON FOTO. Si la que pidió no tiene foto, se abre otra variante del mismo plato que sí tenga.
  const porPrecio = (a, b) => (INDICE.get(a).precio ?? 0) - (INDICE.get(b).precio ?? 0);
  const sinFoto = [];
  const lista = [];
  for (const t of tarjetas.values()) {
    const grupo = [...INDICE.values()].filter((e) => clave(e) === t.clave).map((e) => e.id);
    const pedidos = t.principal ? t.ids : grupo;
    const id = pedidos.filter(tieneFoto).sort(porPrecio)[0] ?? grupo.filter(tieneFoto).sort(porPrecio)[0];
    if (!id) {
      if (t.principal) { const e = INDICE.get(t.ids[0]); sinFoto.push({ nombre: e.tituloGrupo && t.clave.startsWith('g:') ? e.tituloGrupo : e.nombre, precio: e.precio }); }
      continue;
    }
    const e = INDICE.get(id);
    lista.push({ id, nombre: e.tituloGrupo && t.clave.startsWith('g:') ? e.tituloGrupo : e.nombre, precio: e.precio, seccion: e.tituloSeccion, carta: e.carta, marca: e.marca, conVariantes: t.clave.startsWith('g:'), principal: t.principal });
  }
  return { tarjetas: lista.slice(0, MAX_LISTA), sinFoto };
}

/** Productos de las mismas secciones y grupos (para revisar sus fotos en una sola pasada). */
function relacionados(ids) {
  const secciones = new Set(ids.map((id) => INDICE.get(id)?.seccion).filter(Boolean));
  const grupos = new Set(ids.map((id) => INDICE.get(id)?.grupo).filter(Boolean));
  return [...INDICE.values()].filter((e) => secciones.has(e.seccion) || (e.grupo && grupos.has(e.grupo))).map((e) => e.id);
}

// ---------------------------------------------------------------------------
//  Búsqueda completa: IA del CRM → respaldo local
// ---------------------------------------------------------------------------

let avisoSinCatalogo = false;

/**
 * @returns {Promise<{ tarjetas, fuente: 'ia'|'local'|null }>}
 */
export async function buscarPlatos(to, texto) {
  const local = buscarLocal(texto);
  // v3.6: ¿pidió el plato SIN decir cuál? ("quiero malteada", "3 hamburguesas", "opciones de perros"):
  // varios productos empatan en el mejor puntaje → se muestran TODAS las opciones (carrusel),
  // aunque la IA del CRM haya escogido solo una. Si nombró uno ("malteada de oreo",
  // "samuelito burger"), ese gana solo y sale en una tarjeta.
  const tope = local[0]?.score ?? 0;
  const opciones = local.filter((x) => x.score >= tope - 0.01).map((x) => x.e.id);
  const generica = opciones.length >= 2;
  let ids = [];
  let fuente = null;
  const r = await searchProducts(to, texto, { limit: 20 });
  if (r?.items?.length) {
    ids = r.items.map((p) => String(p.id)).filter((id) => INDICE.has(id));
    if (ids.length) fuente = 'ia';
  } else if (r === null && !avisoSinCatalogo) {
    avisoSinCatalogo = true;
    console.warn('[platos] la búsqueda con IA del CRM no está disponible: se usa la búsqueda local. Sube docs/productos-crm-bacano.csv al CRM (Chatbots → IA y conocimiento → Catálogo de productos) y activa la IA.');
  }
  if (generica) { ids = [...new Set([...opciones, ...ids])]; fuente = fuente ?? 'local'; }
  else if (!ids.length && local.length) { ids = local.map((x) => x.e.id); fuente = 'local'; }
  await asegurarFotos(relacionados(ids)); // ¿las fotos existen de verdad? (máx. 3 s, con caché)
  const { tarjetas, sinFoto } = armar(ids, texto);
  return { tarjetas, sinFoto, fuente };
}

// ---------------------------------------------------------------------------
//  Envío
// ---------------------------------------------------------------------------

const enviar = (to, interactive) => sendToWhatsApp({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive', interactive });

/**
 * Texto que acompaña las tarjetas. (El #131009 del carrusel lo causaban productos sin foto, no los
 * saltos de línea ni las *negritas*: BlackStation y Samuelito usan este mismo formato y Meta lo acepta.)
 */
function textoCuerpo(tarjetas, texto) {
  // v1.1 (= v3.9.1 de Samuelito y BlackStation): mensaje corto. La cantidad solo aparece si el
  // cliente pidió más de una ("3 tacos").
  const cantidad = cantidadPedida(texto);
  const n = tarjetas.length;
  const intro = n === 1 ? '¡Aquí la tienes! 👇' : `Encontré ${n} opciones para ti 👇`;
  const pasos = `Toca *Ver*, elige y agrega al carrito 🛒${cantidad && cantidad > 1 ? ` (pon la cantidad: *${cantidad}*)` : ''}`;
  return `${intro}\n\n${pasos}`;
}

const sospechosos = new Map(); // id → hasta cuándo

export async function enviarTarjetas(to, tarjetas, texto = '', { cuerpo = null } = {}) {
  if (!tarjetas.length) return false;
  if (!config.CATALOG_ID) {
    console.error('[platos] CATALOG_ID vacío: no se pueden enviar tarjetas de productos.');
    return false;
  }
  const body = cuerpo ?? textoCuerpo(tarjetas, texto);
  const haySospechoso = tarjetas.some((t) => (sospechosos.get(String(t.id)) ?? 0) > Date.now());
  try {
    if (tarjetas.length === 1) {
      await enviar(to, {
        type: 'product',
        body: { text: body },
        footer: { text: tarjetas[0].marca || negocio.nombre },
        action: { catalog_id: String(config.CATALOG_ID), product_retailer_id: String(tarjetas[0].id) },
      });
      return true;
    }
    // El carrusel exige entre 2 y 10 tarjetas ("must contain a minimum of 2 and maximum of 10 cards").
    if (tarjetas.length >= 2 && tarjetas.length <= MAX_CARRUSEL && config.TARJETAS_CARRUSEL && !haySospechoso) {
      await enviar(to, {
        type: 'carousel',
        body: { text: body },
        action: { cards: tarjetas.map((t, i) => ({ card_index: i, type: 'product', action: { product_retailer_id: String(t.id), catalog_id: String(config.CATALOG_ID) } })) },
      });
      return true;
    }
  } catch (error) {
    // Modo espejo: si Meta rechaza el carrusel (producto sin foto, agotado o que ya no está en el catálogo), se
    // manda la lista. v1.3: la lista no repite "Encontré N opciones" (puede ocultar el producto que no se ve)
    // y esos productos van en lista por 6 h para no volver a fallar.
    console.warn('[platos] no se pudo enviar la tarjeta/carrusel; se envía la lista de productos:', error.response?.data?.error?.message ?? error.message);
    for (const t of tarjetas) sospechosos.set(String(t.id), Date.now() + 6 * 3600 * 1000);
    return enviarLista(to, tarjetas, cuerpoNeutro(body));
  }
  return enviarLista(to, tarjetas, haySospechoso ? cuerpoNeutro(body) : body);
}

/** Platos que el cliente pidió pero aún no tienen foto en el catálogo (no se pueden mostrar en tarjeta). */
export function textoSinFoto(sinFoto) {
  const lineas = sinFoto.slice(0, 8).map((p) => `• ${p.nombre}${p.precio ? ` · $${Number(p.precio).toLocaleString('es-CO')}` : ''}`);
  return `Sí lo tenemos 😋\n\n${lineas.join('\n')}\n\nTodavía no está en nuestro catálogo de WhatsApp, así que no lo puedes agregar al carrito. Escribe *asesor* y una persona toma tu pedido 🙌`;
}

/** Lista de productos con carrito (más de 10 platos, o respaldo del carrusel). */
// v1.3: "Encontré N opciones" no se repite en la lista (la lista oculta los productos que no se ven en el catálogo).
const cuerpoNeutro = (body) => String(body).replace(/^Encontr[ée] \d+ opciones para ti/, 'Mira las opciones para ti');

async function enviarLista(to, tarjetas, body) {
  const secciones = new Map();
  for (const t of tarjetas.slice(0, MAX_LISTA)) {
    const titulo = (t.seccion || 'Productos').slice(0, 24);
    if (!secciones.has(titulo)) secciones.set(titulo, []);
    secciones.get(titulo).push({ product_retailer_id: t.id });
  }
  await enviar(to, {
    type: 'product_list',
    header: { type: 'text', text: 'Lo que encontré 🔎' },
    body: { text: body.slice(0, 1024) },
    footer: { text: negocio.nombre },
    action: { catalog_id: config.CATALOG_ID, sections: [...secciones].slice(0, 10).map(([title, product_items]) => ({ title, product_items })) },
  });
  return true;
}

/** CSV para subir al CRM (Chatbots → IA y conocimiento → Catálogo de productos). */
export function csvParaCrm() {
  const filas = [['id', 'nombre', 'precio', 'categoria']];
  for (const e of INDICE.values()) {
    const categoria = [e.tituloGrupo, e.tituloSeccion, e.marca].filter(Boolean).join(' · ');
    filas.push([e.id, e.nombre, e.precio ?? '', categoria]);
  }
  return filas.map((f) => f.map((v) => (/[;"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(';')).join('\n');
}
