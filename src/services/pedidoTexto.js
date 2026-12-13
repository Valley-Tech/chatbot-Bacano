/**
 * Pedidos escritos y observaciones para la cocina (BacanoBot v1.3, igual que SamuelitoBot v3.10–v3.12 y BlackStationBot v3.11–v3.14).
 *
 * 1. OBSERVACIONES: lo que el cliente pide sobre la preparación, en cualquier momento de la conversación:
 *      "No quiero que le echen salsa de maíz"  → "Sin salsa de maíz"
 *      "la quiero sin salsa piña"              → "Sin salsa piña"
 *      "con poca lechuga", "poca papa ripio"   → "Con poca lechuga", "Poca papa ripio"
 *      "la salsa aparte", "bien asada"         → "La salsa aparte", "Bien asada"
 *    Se anotan en la memoria del turno, van precargadas en el campo "recomendacion" del Flow y,
 *    aunque el cliente las borre u olvide en el Flow, llegan a la comanda de Loggro y al aviso.
 *
 * 2. PEDIDO POR TEXTO (sin carrito): "Veci para pedirte una quesabirria",
 *    "me regalas 3 tacos de birria y una michelada" → los productos exactos con su cantidad.
 *    Si el cliente no dice cuál ("unos tacos", "2 hamburguesas"), ese pedazo queda "dudoso"
 *    y el bot le muestra las opciones (carrusel), como siempre.
 */
import { normalizar } from './conversacion.js';
import { buscarLocal } from './busquedaPlatos.js';
import { precios } from '../data/catalogo.js';
import { direccionEnTexto } from './datosCliente.js';

// ---------------------------------------------------------------------------
//  Observaciones
// ---------------------------------------------------------------------------

const VERBOS_PONER = '(?:echen|eche|echan|eches|echar|echarle|pongan|ponga|pongas|poner|ponerle|agreguen|agregue|agregues|agregar|coloquen|coloque|colocar|incluyan|incluya|tenga|tengan|traiga|traigan|lleve|lleven|venga con|vengan con|vaya con|vayan con|le echen|le pongan)';
const NO_PONER = new RegExp(`\\b(?:no quiero que|que no|no)\\s+(?:le |les |me |nos |se )?(?:(?:vayan|vaya|van|va) a\\s+)?${VERBOS_PONER}\\s+(.+)$`);
const SIN = /\b(sin)\s+(?!(?:domicilio|problema|problemas|embargo|nada|novedad|novedades|cambio|cambios|observaci|recomendaci|borde|bordes|afan|prisa|falta|duda|dudas|mas|nadie|eso)\b)(.+)$/;
const CANTIDAD_ING = /\b((?:con |bien )?(?:poca|poco|pocas|pocos|mucha|mucho|muchas|muchos|extra|bastante|harta|harto|hartas|hartos|doble|menos|abundante)\s+(?!(?:plata|tiempo|hambre|gente|personas|gusto|gustos|carino|cariño|amor|gracias|frio|calor|afan|afán|prisa|suerte|exito|éxito)\b)[a-zñáéíóú]+(?:\s+(?:de\s+)?[a-zñáéíóú]+){0,2})$/;
const OTRAS = [
  /\b((?:la |las |el |los )?(?:salsa|salsas|queso|ensalada|papas?|cebolla|vegetales)\s+(?:aparte|por aparte|separad[oa]s?))\b/,
  /\b((?:la |las |el |los )?(?:salsa|salsas|queso|ensalada|papas?|cebolla|vegetales)\s+(?:aparte|por aparte|separad[oa]s?))\b/,
  /\b(aparte (?:la |las |el |los )?(?:salsa|salsas|queso|ensalada|papas?|cebolla|vegetales))\b/,
  /\b(bien (?:asad[oa]s?|cocid[oa]s?|tostad[oa]s?|dorad[oa]s?|frit[oa]s?|calientes?|crocantes?|crujientes?|gratinad[oa]s?))\b/,
  /\b(t[eé]rmino (?:medio|tres cuartos|3\/4|azul|bien asado))\b/,
  /\b((?:partid[oa]s?|picad[oa]s?|cortad[oa]s?) en (?:\w+\s*){1,3})$/,
  /\b(que (?:venga|vengan|vaya|vayan) (?:sin|con) .+)$/,
];
// Frases que NO son observaciones aunque tengan las palabras ("¿tiene salsa de maíz?").
const PREGUNTA_INGREDIENTE = /\b(tiene|tienen|trae|traen|lleva|llevan|viene con|vienen con|que trae|que lleva)\b/;
const RELLENO_FINAL = /\s*(?:,|\by\b)?\s*(?:por favor|porfa|porfavor|xfa|xf|plis|gracias|muchas gracias|ok|listo|vale)\s*$/;

function limpiarObs(t) {
  return String(t).replace(RELLENO_FINAL, '').replace(/\s+/g, ' ').replace(/^[\s,.;:-]+|[\s,.;:!?-]+$/g, '').trim();
}
const mayuscula = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/** La frase con las tildes del texto original ("salsa de maiz" → "salsa de maíz"). */
function conTildes(original, normal, frase) {
  const o = original.normalize('NFC');
  const plano = o.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const i = normal.indexOf(frase);
  if (i < 0 || plano !== normal) return frase;
  return o.slice(i, i + frase.length).toLowerCase();
}

/**
 * Observaciones del texto y el texto que queda sin ellas (para buscar platos sin que "salsa de maíz"
 * traiga los platos con maíz).
 * @returns {{ observaciones: string[], resto: string }}
 */
export function observacionesEnTexto(texto) {
  const original = String(texto ?? '').replace(/\s+/g, ' ').trim();
  if (!original) return { observaciones: [], resto: '' };
  const normal = normalizar(original);
  const obs = [];
  const quitar = [];
  // Cláusulas: por signos y por " y " / " pero " (así "sin cebolla y sin tomate" da dos observaciones).
  const clausulas = normal.split(/[.;!?¿¡\n]+|,\s*|\s+(?:y|pero|e)\s+(?=(?:sin|con|no|poca|poco|mucha|mucho|extra|bien|la salsa|que no|aparte)\b)/).map((c) => c.trim()).filter(Boolean);
  for (const c of clausulas) {
    const pregunta = PREGUNTA_INGREDIENTE.test(c) && !/\b(sin|no)\b/.test(c);
    if (pregunta) continue;
    let m = c.match(NO_PONER);
    if (m && m[1]) {
      const objeto = limpiarObs(m[1]).replace(/^(?:la|el|los|las|nada de|ningun[ao]?)\s+/, '');
      if (objeto && objeto.split(' ').length <= 6) { obs.push(`Sin ${conTildes(original, normal, objeto)}`); quitar.push(m[0]); continue; }
    }
    m = c.match(SIN);
    if (m) {
      const objeto = limpiarObs(m[2]);
      if (objeto && objeto.split(' ').length <= 6) { obs.push(`Sin ${conTildes(original, normal, objeto)}`); quitar.push(m[0]); continue; }
    }
    m = c.match(CANTIDAD_ING);
    if (m) { const f = limpiarObs(m[1]); obs.push(mayuscula(conTildes(original, normal, f))); quitar.push(m[0]); continue; }
    for (const re of OTRAS) {
      m = c.match(re);
      if (m) { const f = limpiarObs(m[1]); obs.push(mayuscula(conTildes(original, normal, f))); quitar.push(m[0]); break; }
    }
  }
  let resto = normal;
  for (const q of quitar) resto = resto.replace(q, ' ');
  resto = resto.replace(/\b(?:y|pero|e)\s*$/, '').replace(/\s+/g, ' ').replace(/^[\s,.;]+|[\s,.;]+$/g, '').trim();
  return { observaciones: [...new Set(obs)], resto };
}

/** "No", "ninguna", "así está bien", "nada" → el cliente no tiene observaciones. */
export const sinObservaciones = (texto) => /^(no+|nop|nope|ninguna|ninguno|nada|ningun[ao]?|no gracias|no señor[ae]?|no senor[ae]?|asi esta bien|asi esta perfecto|asi|normal|todo normal|todo bien|como viene|como venga|sin observaciones|sin observacion|sin recomendaciones|no tengo|no hay|ok|listo|dale|perfecto|esta bien|no,? (gracias|asi esta bien|ninguna|nada))[\s!.👍🙏😊]*$/.test(normalizar(texto));

// ---------------------------------------------------------------------------
//  Pedido escrito
// ---------------------------------------------------------------------------

/** ¿El cliente está pidiendo/comprando (no preguntando)? */
const COMPRA = /\b(quiero|quisiera|queremos|deseo|deseamos|necesito|necesitamos|regalame|regaleme|regalenme|regalanos|dame|deme|denme|danos|mandame|mandeme|manden|mandenme|traeme|traigame|vendeme|vendame|ponme|pongame|anotame|anoteme|agregame|agregueme|enviame|envieme|pideme|me (?:regala|regalas|regalan|da|das|dan|trae|traes|traen|manda|mandas|mandan|vende|vendes|venden|pone|pones|ponen|envia|envias|envian|anota|anotas|agrega|agregas|puedes vender|puede vender|pueden vender|pueden mandar|puedes mandar|pueden regalar|puedes regalar)|para (?:pedir|pedirte|pedirle|pedirles|ordenar|encargar)|pedirte|pedirle|pedirles|ordenar|encargar|voy a (?:querer|pedir|llevar)|vamos a (?:querer|pedir|llevar)|me llevo|nos llevamos|agrega|agregue|agregale|sumale|suma)\b/;
// v3.12: también "unos" / "unas" ("y unas chips de plátano").
const EMPIEZA_CANTIDAD = /^(?:y\s+|tambien\s+|ademas\s+|otra?\s+)?(?:un|una|uno|unos|unas|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|\d{1,2})\b/;
export const esCompra = (texto) => {
  const t = normalizar(texto).replace(/[¿?¡!.,]/g, ' ').replace(/\s+/g, ' ').trim();
  return COMPRA.test(t) || EMPIEZA_CANTIDAD.test(t);
};

const NUM = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10 };
const UNIDAD = '(?:porciones|porcion|personas|persona|pax|litros?|lts?|l|ml|oz|onzas|carnes|sabores|gramos|gr|g)';
/** Números escritos que identifican la variante ("para 4 personas", "1.5", "litro y medio", "personal"). */
function numerosVariante(t) {
  const s = t.replace(/\blitro y medio\b/g, '1.5').replace(/(\d),(\d)/g, '$1.$2');
  const out = new Set();
  for (const m of s.matchAll(/\b(\d+(?:\.\d+)?)\b/g)) out.add(m[1]);
  for (const m of s.matchAll(/\b(dos|tres|cuatro|cinco|seis|ocho|doce)\s+(?=personas|porciones)/g)) out.add(String(NUM[m[1]] ?? { doce: 12, ocho: 8, seis: 6 }[m[1]]));
  return out;
}
const numerosNombre = (nombre) => new Set([...normalizar(nombre).replace(/(\d),(\d)/g, '$1.$2').matchAll(/\b(\d+(?:\.\d+)?)\b/g)].map((m) => m[1]));

/** Cantidad pedida en un pedazo: "2 perros" → 2; "picada para 4 personas" → 1 (el 4 es de la variante). */
function cantidadDe(t, consumidos = new Set()) {
  const s = t.replace(/(\d),(\d)/g, '$1.$2');
  const re = new RegExp(`\\b(\\d{1,2}|un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\\b(?!\\s*(?:\\.\\d|${UNIDAD}\\b))`, 'g');
  for (const m of s.matchAll(re)) {
    const v = /\d/.test(m[1]) ? Number(m[1]) : NUM[m[1]];
    if (/\d/.test(m[1]) && consumidos.has(m[1])) continue;
    const antes = s.slice(Math.max(0, m.index - 14), m.index);
    if (/para\s*$/.test(antes)) continue; // "para 4" (personas)
    // "habitación #13", "mesa 5", "apto 302": es la dirección, no la cantidad.
    if (/(#|\bno\.?|\bnumero|\bnum|\bhabitacion|\bhab|\bapto|\bapartamento|\bcasa|\bmesa|\bpiso|\btorre|\bbloque|\blocal|\bcalle|\bcll|\bcarrera|\bcra|\bkr|\bmz|\bmanzana|\blote)\s*\.?\s*$/.test(antes)) continue;
    if (v >= 1 && v <= 30) return v;
  }
  return 1;
}

/** Un pedazo del pedido → { id, nombre, cantidad } o null si no se sabe cuál es (varias opciones). */
export function resolverPedazo(pedazo) {
  const res = buscarLocal(pedazo);
  if (!res.length) return { estado: 'nada' };
  const tope = res[0].score;
  let cand = res.filter((r) => r.score >= tope - 0.01);
  const nums = numerosVariante(normalizar(pedazo));
  if (cand.length > 1 && nums.size) {
    const conNum = cand.filter((r) => [...numerosNombre(r.e.nombre)].some((n) => nums.has(n)));
    if (conNum.length) cand = conNum;
  }
  if (cand.length > 1) {
    // "personal" / "familiar" / "pequeña"… palabras de la variante que solo una tiene.
    const ws = normalizar(pedazo).split(' ');
    const conPalabra = cand.filter((r) => ws.some((w) => w.length >= 4 && normalizar(r.e.nombre).split(' ').includes(w) && cand.filter((o) => normalizar(o.e.nombre).split(' ').includes(w)).length === 1));
    if (conPalabra.length === 1) cand = conPalabra;
  }
  // v1.3 (Bacano): el mismo plato en paquetes ("Tacos de Birria x1" y "x3"): "3 tacos de birria" → 1 paquete
  // x3; "6 tacos al pastor" → 2 paquetes x3; "2 tacos" o "un taco" → x1. Si no dice cuántos, se pregunta.
  if (cand.length > 1) {
    const paquete = (n) => Number(normalizar(n).match(/\bx\s*(\d+)$/)?.[1]) || 0;
    const base = (n) => normalizar(n).replace(/\s*\bx\s*\d+$/, '');
    const cuantos = /\b(\d{1,2}|un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b/.test(normalizar(pedazo));
    if (cuantos && cand.every((r) => paquete(r.e.nombre)) && new Set(cand.map((r) => base(r.e.nombre))).size === 1) {
      // "4 tacos de birria" → 1 x3 + 1 x1 (de mayor a menor paquete).
      let n = cantidadDe(normalizar(pedazo));
      const packs = cand.map((r) => ({ e: r.e, k: paquete(r.e.nombre) })).sort((a, b) => b.k - a.k);
      const partes = [];
      for (const x of packs) {
        const q = Math.floor(n / x.k);
        if (q > 0) { partes.push({ id: x.e.id, nombre: x.e.nombre, cantidad: q, precio: precios[x.e.nombre] ?? x.e.precio ?? null }); n -= q * x.k; }
      }
      if (n > 0 || !partes.length) return { estado: 'dudoso', opciones: cand.map((r) => r.e.id) };
      return { estado: 'ok', ...partes[0], extra: partes.slice(1) };
    }
  }
  if (cand.length !== 1) return { estado: 'dudoso', opciones: cand.map((r) => r.e.id) };
  const e = cand[0].e;
  const cantidad = cantidadDe(normalizar(pedazo), numerosNombre(e.nombre));
  // (El precio sale de data/catalogo.js; si no se sabe, null y el bot lo busca en el CRM.)
  return { estado: 'ok', id: e.id, nombre: e.nombre, cantidad, precio: precios[e.nombre] ?? e.precio ?? null };
}

/**
 * Pedido escrito → { items: [{ id, nombre, cantidad, precio }], dudosos: [pedazo], nada: [pedazo] }.
 * Divide por comas, " y ", " más ", saltos de línea ("una picada para 4 y 2 coca colas personales").
 */
/**
 * v3.13: "una salchipapa con papas", "una pechuga asada con patacón": lo que va después de "con"/"sin"
 * es un agregado o una elección, no otro producto (antes "con papas" sacaba la Porción de Papa o el
 * Perro Sencillo + Papas). Se usa el texto completo solo si el producto lleva esas palabras en el
 * nombre ("brownie con helado", "agua con gas", "perro sencillo con papas").
 */
function resolverConAgregado(pedazo) {
  const partes = pedazo.split(/\s+(?:con|sin)\s+/);
  const completo = resolverPedazo(pedazo);
  if (partes.length < 2) return completo;
  const cola = partes.slice(1).join(' ').split(/\s+/).filter((w) => w.length >= 3).map((w) => w.replace(/(es|s)$/, ''));
  if (completo.estado === 'ok' && cola.some((w) => normalizar(completo.nombre).includes(w)) && partes[0].split(/\s+/).some((w) => w.length >= 4 && normalizar(completo.nombre).includes(w.replace(/(es|s)$/, '')))) return completo;
  const cabeza = resolverPedazo(partes[0]);
  return cabeza.estado === 'nada' ? completo : cabeza;
}

export function productosEnTexto(texto) {
  // v1.3: la dirección ("hotel Pa mi Tierra habitación #13") y el pago ("pago efectivo")
  // no son productos: se quitan antes de buscar (antes "#13" salía como cantidad 13).
  const dir = direccionEnTexto(texto);
  let base = String(texto ?? '');
  if (dir) base = base.replace(dir, ' ');
  base = base.replace(/\b(pago|pagar[eé]?|pagamos|te pago|le pago)\s+(en|con|por|de)?\s*(efectivo|transferencia|nequi|daviplata|pse|tarjeta|bancolombia)\b/gi, ' ');
  const t = normalizar(base).replace(/[¿?¡!]/g, ' ');
  const pedazos = t.split(/\n|,|;|\s+\+\s+|\s+(?:y|mas|tambien|ademas|con)\s+(?=(?:un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|\d{1,2})\b)/).map((p) => p.trim()).filter(Boolean);
  const items = [];
  const dudosos = [];
  const nada = [];
  for (const p of pedazos) {
    const r = resolverConAgregado(p);
    if (r.estado === 'ok') {
      for (const x of [r, ...(r.extra ?? [])]) { // v1.3: paquetes ("4 tacos" = x3 + x1)
        const ya = items.find((i) => i.id === x.id);
        if (ya) ya.cantidad += x.cantidad; else items.push({ id: x.id, nombre: x.nombre, cantidad: x.cantidad, precio: x.precio });
      }
    } else if (r.estado === 'dudoso') dudosos.push(p);
    else nada.push(p);
  }
  return { items, dudosos, nada };
}

// ---------------------------------------------------------------------------
//  v3.13 · Elección del plato ("con patacón") y "¿es la misma u otra más?"
// ---------------------------------------------------------------------------

const raiz = (w) => normalizar(w).replace(/(es|s)$/, '');
const palabrasDe = (t) => normalizar(t).replace(/[^a-z0-9ñ\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 4).map(raiz);

/**
 * ¿El texto elige una de las opciones del plato? opciones = [["papa", "patacones"]].
 * "con patacón" → "patacones"; "que sea con papas" → "papa"; nada → null.
 */
export function eleccionEnTexto(texto, opciones = []) {
  const palabras = palabrasDe(texto);
  for (const grupo of opciones) {
    for (const alt of grupo) {
      const ws = palabrasDe(alt);
      if (ws.length && ws.some((a) => palabras.some((p) => p === a || (p.length >= 5 && a.startsWith(p)) || (a.length >= 5 && p.startsWith(a))))) return alt;
    }
  }
  return null;
}

/** "Una pechuga asada con patacón por favor" → "con patacón" (la parte que la cocina debe leer). */
export function fraseEleccion(texto, alternativa) {
  const t = String(texto ?? '').replace(/\s+/g, ' ').trim();
  const m = t.match(/\b(s[oó]lo con|solamente con|pero con|que sea con|que venga con|que sea|que venga|con|en vez de|en lugar de|cambiar|cambia)\b.*$/i);
  const frase = (m ? m[0] : `con ${alternativa}`).replace(/[\s,.!]*(por ?favor|porfa|porfis|gracias|xfa|xf)[\s.!]*$/i, '').replace(/[.!\s]+$/, '').trim();
  return frase.charAt(0).toLowerCase() + frase.slice(1);
}

/** ¿Tiene una palabra de elección ("con", "en vez de", "que sea")? (sin ella, "papas" puede ser otro plato) */
export const tieneConector = (texto) => /\b(con|s[oó]lo con|en vez de|en lugar de|que sea|que venga|cambiar|cambia)\b/i.test(String(texto ?? ''));

/** Respuesta a "¿Es la misma o quieres otra más?": 'misma' | 'otra' | null. */
export function respuestaDuplicado(texto) {
  const n = normalizar(texto).replace(/[¿?¡!.,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(no|nop|no no)?\s*(es |son |era |eran )?(la misma|el mismo|lo mismo|las mismas|los mismos|misma|mismo|una sola|uno solo|una nada mas|solo una|solo uno|sola una|solamente una|solamente uno|nada mas una|nada mas uno|una no mas|es una|es uno|no otra|no quiero otra|no mas|ninguna mas|no,? (es )?la misma|no,? solo una)( sola| solo)?( no mas)?( por favor| porfa| gracias)?$/.test(n)) return 'misma';
  if (/^(no)$/.test(n)) return 'misma';
  if (/^(si,? )?(otra|otro|otra mas|otro mas|una mas|uno mas|quiero otra|quiero otro|son dos|son 2|dos|2|adicional|otra adicional|si otra|si,? otra mas|agregala|agregalo|agregame otra|me das otra|me regalas otra)( por favor| porfa)?$/.test(n)) return 'otra';
  return null;
}

// ---------------------------------------------------------------------------
//  v3.11 / v3.14 · Confirmación del pedido por texto ("confirmo", "así está bien", "envíalo")
// ---------------------------------------------------------------------------

// Frases que confirman siempre (con un pedido pendiente).
const CONFIRMA = [
  /\bconfirm(?:o|a|ar|ado|ada|amos|e|en|enlo|amelo|alo|ala|elo|acion|aciones|aria|ariamos|ando)\b/,
  /\b(?:afirmativo|aceptado|aceptada|acepto|aceptamos|aprobado|aprobada|apruebo)\b/,
  /\b(?:asi|tal cual|tal como esta) (?:esta|estaria|queda|quedaria) (?:bien|perfecto|ok|excelente|listo)\b/,
  /\b(?:esta|queda|quedo) (?:bien|perfecto) asi\b/,
  /\btodo (?:esta |queda |quedo )?(?:correcto|en orden)\b/,
  /\btodo (?:esta|queda|quedo) (?:bien|perfecto|ok)\b/,
  /\b(?:envia|envien|envie|manda|manden|mande|despacha|despachen|despache|pasa|pasen|pase|mete|metan|monta|monten|haz|has|hagan|haga|hacer|hace|realiza|realicen|realizar|enviar|mandar|despachar|tramitar|tramita|tramiten|procesa|procesen|procesar)(?:me|nos)?(?:lo|la|los|las)\b/,
  /\b(?:hacer|haz|has|hagan|haga|hagame|hazme|hagamos|realiza|realizar|realicen|enviar|envia|envien|envie|enviame|mandar|manda|manden|mande|mandame|pasar|pasa|pasen|montar|monta|monten|meter|mete|metan|procesar|procesa|procesen|tramitar|tramita|tramiten|despachar|despacha|despachen)\s+(?:el|mi|este|ese|nuestro)\s+pedido\b/,
  /\b(?:proceda|procedan|procede|proceder|adelante|hagale pues|hagale|dale pues|de una vez|enviar ya|manda ya|envialo ya|mandalo ya)\b/,
  /\bpedido (?:confirmado|listo|aprobado)\b/,
];
// Solo cuando el bot acaba de preguntar "¿Está todo bien? / ¿Lo confirmamos?".
const CONFIRMA_DEBIL = /^(?:si+|sip|sii|claro|claro que si|si claro|si senor|si senora|ok+|okey|okay|oki|listo|dale|de una|va|vale|perfecto|perfecta|correcto|exacto|eso es|eso|asi|asi es|si asi|si,? (?:asi|esta bien|todo bien|correcto|perfecto|listo|dale|de una)|todo bien|esta bien|bien|super|excelente|hecho|de acuerdo|deacuerdo|👍|👌|✅)$/;
// Negaciones o dudas: "no lo confirmes", "todavía no", "espera", "¿cómo confirmo?".
const NIEGA = /\b(?:no|ni|aun no|todavia no|aun no|nunca)\s+(?:lo |la |me |te |se )?(?:confirm|envi|mand|hag|acept|proced|despach|pas|mont|met)/;
const ESPERA = /\b(?:espera|esperame|esperen|esperate|un momento|momentico|momento|un segundo|mejor no|cancel|cambi|quitar|quita|quiten|agregar|agrega|agreguen|anade|adicion|reserva|reservar|reservacion)\b/;
const PREGUNTA = /^(?:y )?(?:como|cuando|donde|que|cual|cuales|por que|porque|para que|ya (?:esta|quedo|se)|me (?:confirmas|confirman)|puedo|se puede|hay que)\b/;
// "ya te confirmo", "te confirmo más tarde", "luego lo confirmo": lo confirmará después.
const DESPUES = /\b(?:(?:ya|luego|despues|ahorita|ahora|mas tarde|en un rato|en un momento|en un ratico|manana) (?:te |les |le )?(?:lo |la )?confirm\w*|(?:te|les|le) (?:lo |la )?confirm\w* (?:luego|despues|ahorita|mas tarde|en un rato|en un momento|en un ratico|manana|ya)|voy a confirmar|te aviso|les aviso|le aviso)\b/;

/**
 * ¿El cliente confirma su pedido por texto? ("confirmo", "así está bien", "envíalo", "hagan el pedido").
 * Con `debil: true` (el bot acaba de mostrar el resumen con "¿Está todo bien?") también valen
 * "sí", "ok", "listo", "dale", "perfecto".
 * No cuentan: preguntas ("¿cómo confirmo?"), negaciones ("todavía no lo envíes"), "espera", "agrega…",
 * "quita…", la reserva, ni mensajes largos.
 */
export function esConfirmacion(texto, { debil = false } = {}) {
  const crudo = String(texto ?? '').trim();
  if (!crudo || /[¿?]/.test(crudo)) return false;
  const n = normalizar(crudo).replace(/[¡!.,;:]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!n || n.split(' ').length > 20) return false;
  if (PREGUNTA.test(n) || NIEGA.test(n) || ESPERA.test(n) || DESPUES.test(n)) return false;
  if (CONFIRMA.some((re) => re.test(n))) return true;
  return debil && CONFIRMA_DEBIL.test(n.replace(/\s*(por favor|porfa|porfavor|gracias|muchas gracias|veci|amigo|amiga)\s*$/g, '').trim());
}

/** "no lo confirmes todavía", "espera", "ya te confirmo": el cliente pide que el pedido espere. */
export function esperarConfirmacion(texto) {
  const crudo = String(texto ?? '').trim();
  if (!crudo || /[¿?]/.test(crudo)) return false;
  const n = normalizar(crudo).replace(/[¡!.,;:]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (n.split(' ').length > 12) return false;
  const pausa = '(?:espera|esperame|esperate|esperen|un momento|un momentico|momentico|un segundo|dame un momento|dame un segundo|ya vuelvo|ya te digo|luego te digo)';
  return NIEGA.test(n) || DESPUES.test(n) || new RegExp(`^${pausa}(?: (?:por favor|porfa|porfis|veci|ya vuelvo|ya te digo|un momento|un segundo))*$`).test(n);
}
