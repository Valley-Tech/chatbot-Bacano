# Conversación, búsqueda de platos y seguimiento del pedido (BacanoBot)

## 1. Búsqueda de platos con IA y tarjetas
El cliente escribe lo que quiere ("me regalas 3 tacos de birria", "una hamburgesa", "tienen micheladas?") y el bot le muestra los platos en tarjetas del catálogo:

| Resultados | Mensaje |
|---|---|
| 1 plato | Tarjeta de producto (`interactive.type = product`) |
| 2 a 10 | **Carrusel de productos** (`interactive.type = carousel`): no necesita plantilla ni aprobación de Meta |
| Más de 10 | La carta de esa sección (lista de productos con carrito) |

- **IA:** la búsqueda usa la IA del CRM, igual que MerkCentro24 (`POST /api/v1/bot/ai/products/search`). Hay que subir `docs/productos-crm-bacano.csv` al CRM: Chatbots → BacanoBot → IA y conocimiento → **Catálogo de productos**. Si la IA está apagada o el CRM no responde, el bot usa una búsqueda local que tolera errores ("hamburgesa", "quesabiria", "tacos").
- **Una tarjeta por plato:** con variantes en Meta (`VARIANTES_META=true`), "Hamburguesas" es una sola tarjeta y la sencilla, la especial y la chingona se eligen dentro. Si el cliente nombra la variante ("hamburguesa chingona"), la tarjeta abre esa.
- **Sin decir cuál** ("quiero malteada", "3 hamburguesas", "opciones de tacos"): se muestran TODAS las opciones en carrusel, aunque la IA del CRM haya escogido una. Si solo hay una ("quiero una quesabirria"), sale una tarjeta.
- **Pide un producto** ("¿qué hamburguesas tienen?", "¿tienen micheladas?", "muéstrame los jugos"): solo las tarjetas, sin texto de la IA.
- **Cantidad:** "3 tacos" → el mensaje le recuerda poner 3 en el carrito.
- **Preguntas sobre un plato** ("¿la quesabirria qué trae?", "¿cuál me recomiendas?"): responde la IA y debajo envía la tarjeta para pedir.
- **Solo productos con foto:** un producto sin foto en Meta no aparece en WhatsApp y hace fallar el carrusel (#131009). El bot lo filtra con `docs/catalogo-meta-bacano.csv` (`SOLO_CON_FOTO`) y, si el cliente lo pidió, le dice el precio y que escriba *asesor*. Lista de productos sin foto: `docs/REVISAR-LOGGRO.md`.
- **Si cambian los productos en Loggro:** vuelve a correr `npm run catalogo -- productos.json` (regenera `src/data/catalogo.js` y los dos CSV) y sube de nuevo el CSV al CRM y a Meta.

## 2. Conversación coherente
- **Bienvenida:** sale una sola vez por cliente en cada turno (`HORA_APERTURA` → `HORA_CIERRE`; 17:00 → 23:00).
  - Si el cliente vuelve a saludar, el bot responde "¡Hola de nuevo!" y, si tiene un pedido sin terminar, se lo recuerda.
  - "Hola, ¿se demora mucho?": el bot quita el saludo y responde la pregunta.
- **Cortesías:** "gracias", "ok", "listo", 👍 reciben una respuesta corta, nunca la bienvenida.
- **Preguntas de tiempos, pagos, domicilio o estado del pedido:** van a la IA del CRM, aunque mencionen un plato.
- **Lo que antes quedaba sin respuesta** ("se demora", "vamos a ir allá"): ahora lo responde la IA. El botón "¿Resolví tu pregunta?" solo sale cuando fue una pregunta.
- **Fuera de horario:**
  - El aviso de "cerrado" completo sale una vez cada 2 horas; después, una línea corta.
  - Los carritos no se toman: el bot da el horario.
  - Un pedido que empezó antes del cierre sí se termina (Flow y botones).
- **`NO_RESPONDER_A`:** números a los que el bot no responde, por ejemplo el personal que escribe a la línea.

## 3. Pedido: confirmar, agregar, cambiar, recordar y adicionales
1. **Carrito → confirmación:** el bot muestra el resumen con tres botones antes de enviar el Flow de datos: **Confirmar pedido ✅**, **Agregar más ➕** y **Cambiar pedido ✏️**.
   - Agregar más: el siguiente carrito se suma al pedido.
   - Cambiar pedido: el siguiente carrito reemplaza el pedido.
2. **Otro carrito con el pedido sin terminar** (el caso de la ensalada mediana → pequeña): el bot pregunta **"Agregar al pedido"** o **"Reemplazar pedido"**.
3. **Flow:** lee el pedido cuando el cliente lo abre. Por eso los cambios hechos antes de llenarlo quedan en el pedido.
4. **Recordatorio:**
   - Si no confirma o no llena el Flow, el bot se lo recuerda cada `RECORDATORIO_PEDIDO_MIN` minutos (5), máximo `RECORDATORIO_PEDIDO_MAX` veces (2). El último recordatorio le ofrece escribir *cancelar*.
   - Si el cliente escribe, el conteo se reinicia, para no interrumpirlo.
   - Si el cliente hace una pregunta, el bot la responde y luego le recuerda el pedido.
   - Los recordatorios se detienen cuando llena el Flow, cancela o arma otro pedido.
5. **Adicional:** si ya llenó el Flow y en los siguientes `ADICIONAL_MINUTOS` (60) envía otro carrito, el bot pregunta si es un **adicional**.
   - Si es adicional, usa los mismos datos de entrega y pago, **sin volver a llenar el Flow y sin cobrar domicilio otra vez**.
   - Avisa al negocio (plantilla con "Adicional"), a Loggro ("➕ ADICIONAL") y a Google Sheets.
   - Si pagó con transferencia, le pide el comprobante del adicional.
6. **Cambios después de llenar el Flow** (quitar algo de un pedido que ya está en cocina): los atiende un asesor.

Los recordatorios viven en la memoria del bot: si Railway reinicia el servicio, los pendientes no se envían.

## v1.1 · Memoria del turno, datos del pedido en el chat y textos cortos

- **Memoria del turno** (`src/services/memoria.js`): el bot guarda lo que se habló hoy (mensajes del cliente, respuestas, tarjetas, carritos y botones) y se lo pasa a la IA del CRM en cada pregunta, con una nota de lo que el cliente ya decidió. Dura hasta `HORA_CIERRE` + `MEMORIA_GRACIA_MIN` (60). Vive en la memoria del servidor: un redeploy la borra (despliega fuera del horario). `MEMORIA_IA=false` la apaga.
- **Datos del pedido escritos en el chat** (`src/services/datosCliente.js`): "pago por transferencia / con Nequi / en efectivo", "paso a recoger", "a domicilio a la calle 10 # 5-20" se anotan (las preguntas, como "¿reciben transferencia?", no cuentan). El resumen del pedido muestra "📝 Anoté: …".
- **Respuestas directas sobre el pedido**: "¿y el valor?", "¿cuánto es?" → el total (y las cuentas si ya lo envió con transferencia). "pago en efectivo" sin pedir un plato → "Listo, anoté…" + recordatorio del pedido.
- Un pedido con datos de pago ("3 tacos, pago por transferencia") ya no se va a la IA: salen las tarjetas.
- **Flow precargado** (`FLOW_PRECARGA`, apagado por defecto): ver `docs/FLOW-PEDIDO-PRECARGADO.md`.
- **Textos más cortos**: sin "(Si es a domicilio se suman $3.000)" (solo "+ $3.000 del domicilio" si el cliente ya dijo que es a domicilio); la carta dice "Elige y agrega al carrito 🛒"; tarjetas: "Encontré N opciones para ti 👇 / Toca *Ver*, elige y agrega al carrito 🛒"; bienvenida sin "Escribe *ayuda*…".
- **Búsqueda avanzada** con los nombres de Loggro: sinónimos (taquitos, quesa, ramen, doritos locos, chelada, gaseosa → Coca-Cola, raspao…), y la sección de la carta ya no mete platos de otra familia ("tacos" no trae burritos ni dorilocos; "salchipapa" no trae hamburguesas; "jugo" no trae frappés).

## 6. v1.3 · Pedido por escrito más rápido (como BlackStationBot v3.11–v3.14)
- **Pedido escrito sin carrito:** "me regalas 3 tacos de birria y una michelada, pago en efectivo, para el barrio La Granja" entra directo al pedido con los precios de `data/catalogo.js`. Los paquetes se arman solos: "3 tacos de birria" = Tacos de Birria x3; "4 tacos" = x3 + x1. Si no dice cuál ("unos tacos"), salen las opciones.
- **Orden del pedido:** ¿domicilio o recoger? (sin precios) → ¿alguna observación? (solo *Sin observaciones ✅*) → resumen con el total.
- **Observaciones** ("sin cebolla", "la salsa aparte") en cualquier momento: van precargadas en Recomendaciones y siempre llegan a Loggro, Sheets y el aviso.
- **Plato repetido:** "¿Es la misma o quieres otra más?".
- **Confirmación por texto:** "confirmo", "así está bien", "envíalo", "hagan el pedido"… envían el pedido sin el formulario; lo que falte (entrega, pago, nombre) se pide en el chat. "Espera" / "ya te confirmo" lo dejan pendiente.
- **Sin formulario:** en el último recordatorio, con los datos completos, "Enviar así" o envío automático a los `RECORDATORIO_PEDIDO_MIN` minutos (`PEDIDO_SIN_FLOW=true`). La comanda dice 💬 PEDIDO POR CHAT. Si después llena el Flow, no se repite.
- **Lista de cartas una vez por turno:** "Pedir" otra vez → "¿Qué más quieres agregar?" o "¿Qué se te antoja?" (botones *Bebidas y postres* y *Seguir con mi pedido* / *Ver la carta*). "Agregar más" ya no reenvía la lista.
