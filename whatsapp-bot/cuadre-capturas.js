// Cuadre por CAPTURAS (6-dic-2026): Yandry le manda al bot (su chat privado con el bot) la captura de una transacción
// (chat con el cliente, comprobante, pantalla de Más Parley...). La IA lee qué operación es y el monto, y el bot registra
// SOLO las dos partes en el Cuadre (hoja "CuadreMovimientos"):
//   Recarga a cliente   -> entra al banco,            sale de la Caja Más Parley
//   Retiro de cliente   -> entra a la Caja Más Parley, sale del banco
//   Me recargo          -> sale de la Caja Más Parley, entra a la Cuenta Jugador Más Parley
//   Me retiro           -> sale de la Cuenta Jugador (7-dic: solo eso; el dinero llega después)
//   Pago / salida       -> sale del banco (transferencia mía a una cuenta que no es mía; solo se registra la salida)
//   Me pagan mi retiro  -> entra al banco (la transferencia del agente que me paga mi retiro)
//   Compro saldo        -> sale del banco, entra a la caja de agente (Más Parley u otra casa)
// Cuenta de jugador de Yandry en Más Parley: a nombre de ALBERTO ZAMBRANO (también vale si sale Yandry Zambrano).
//   Pago stake / VIP    -> entra al banco
// Nunca se registra dos veces: misma imagen (huella), mismo número de comprobante, o un stake/VIP que ya se acreditó
// con el botón de "¿A qué cuenta llegó?". Si escribes un texto con la foto (ej. "retiro 50 pichincha"), la IA lo usa.
// Cada registro trae botones para cambiar la operación, el banco o deshacerlo.

let H = null;
const HOJA = 'CuadreMovimientos';
const BANCOS = [['pichincha', 'Banco Pichincha'], ['guayaquil', 'Banco Guayaquil'], ['pacifico', 'Banco Pacífico'], ['produbanco', 'ProduBanco']];
const CAJAS = { masparley: 'Caja Más Parley', ecuabet: 'Caja Ecuabet', onexbet: 'Caja OneXBet' };
const JUGADOR = ['jugadormasparley', 'Cuenta Jugador Más Parley'];
const OPS = {
  rc: 'Recarga a cliente', rt: 'Retiro de cliente', cs: 'Compro saldo', mr: 'Me recargo', mt: 'Me retiro', cm: 'Me pagan mi retiro', sa: 'Pago / salida', pg: 'Pago stake / VIP'
};
const nombreCuenta = (id) => (BANCOS.find((b) => b[0] === id) || [])[1] || CAJAS[id] || (id === JUGADOR[0] ? JUGADOR[1] : id);
const pendientes = new Map(); // id corto -> { sha, monto, banco, casa, op, ref, fecha, cliente, hecho, ts }
const MODELOS = () => [process.env.COMPROBANTE_MODELO, 'claude-haiku-5-5', 'claude-sonnet-5'].filter(Boolean).filter((m, i, a) => a.indexOf(m) === i);

// Partes del cuadre de cada operación: [cuenta, 'in'|'out']
function partes(p) {
  const casa = p.casa || 'masparley';
  switch (p.op) {
    case 'rc': return [[p.banco, 'in'], [casa, 'out']];
    case 'rt': return [[casa, 'in'], [p.banco, 'out']];
    case 'mr': return [['masparley', 'out'], [JUGADOR[0], 'in']];
    case 'mt': return [[JUGADOR[0], 'out']];
    case 'cm': return [[p.banco, 'in']];
    case 'sa': return [[p.banco, 'out']];
    case 'cs': return [[p.banco, 'out'], [casa, 'in']];
    case 'pg': return [[p.banco, 'in']];
    default: return [];
  }
}
const necesitaBanco = (op) => op !== 'mr' && op !== 'mt';
const DEL_DUENO = ['mr', 'mt', 'cm', 'cs', 'sa']; // operaciones del dueño: no se registra cliente

async function leerConIA(buf, texto) {
  const key = String(process.env.ANTHROPIC_API_KEY || '').trim();
  if (!key) return { error: 'falta ANTHROPIC_API_KEY en Railway' };
  const hoy = H.hoyEC();
  const sistema = `Lees capturas de transacciones de PAYWIN, una agencia de recargas y retiros de Ecuador (operador de la casa Más Parley; también Ecuabet y OneXBet). El dueño te manda la captura de un chat con un cliente, un comprobante bancario o una pantalla de la casa, y tú dices qué operación fue.
Operaciones:
- "rc" RECARGA A CLIENTE: el cliente le transfiere/deposita al dueño para que le cargue saldo en su cuenta de la casa (ej. comprobante que manda el cliente, "recárgame", "recarga realizada", recibo de recarga).
- "rt" RETIRO DE CLIENTE: el cliente retira saldo de la casa y el dueño le transfiere el dinero a su banco (ej. "retiro", "nota de retiro", el dueño mandando una transferencia al cliente).
- "cs" COMPRO SALDO: el dueño le compra saldo a otro agente/operador para su CAJA DE AGENTE: en el chat el dueño manda su comprobante de transferencia (sale de su banco) y la otra persona le manda un comprobante/voucher de depósito de la casa (Más Parley u otra). Si el dueño transfiere y le devuelven un comprobante de Más Parley, es esto (no es un retiro de cliente).
- "mr" ME RECARGO: recarga a la PROPIA cuenta de jugador del dueño en Más Parley (sale de su caja de agente). Su cuenta de jugador está a nombre de ALBERTO ZAMBRANO (también puede salir Yandry Zambrano): toda recarga a ese jugador es "mr", nunca "rc".
- "mt" ME RETIRO: el dueño retira saldo de SU cuenta de jugador (ALBERTO ZAMBRANO) en Más Parley: pantalla o nota de retiro a ese jugador. El dinero todavía no llega al banco.
- "cm" ME PAGAN MI RETIRO: otro agente le transfiere al dueño el dinero de su propio retiro (entra a su banco). En el chat se ve que el dueño pidió/hizo su retiro y el agente le manda la transferencia.
- "sa" PAGO / SALIDA: la captura es SOLO un comprobante de transferencia que SALE de una cuenta del dueño (ej. "Transferencia exitosa" desde su ProduBanco, Pichincha o Guayaquil) hacia una cuenta que NO es suya, y no se ve más contexto (sin chat que diga que es retiro de cliente o compra de saldo). Solo se registra la salida de su banco; a dónde llega no importa. Esto es una operación clara: seguro=true.
- "pg" PAGO DE STAKE o MEMBRESÍA VIP: un cliente paga $20 de stake de pago o $50 de membresía VIP.
- "no" si no es una transacción.
Cuentas del dueño QUE SE USAN (las únicas; cualquier otra cuenta es de otra persona) (6 dic 2026): pichincha = Banco Pichincha ahorros 2217027021, titular JOHAN MACAO; guayaquil = Banco Guayaquil ahorros 0063393334, titular Celso Johan Macao Herrera; produbanco = ProduBanco ahorros 20009425568, titular Yandry Marcelo Zambrano. Si ves uno de esos números de cuenta o titulares, ese es el banco del dueño; esos titulares NUNCA son el cliente.
Bancos posibles (id): pichincha, guayaquil, pacifico, produbanco. Es el banco DEL DUEÑO donde entra o sale el dinero (en una recarga, el banco destino de la transferencia del cliente; en un retiro, el banco desde el que el dueño paga). Si no se ve, null.
Casa (id): masparley, ecuabet, onexbet. Si no se ve, "masparley".
Hoy es ${hoy}. Responde SOLO con el JSON, sin explicación antes ni después, en una sola línea: {"op":"rc|rt|cs|mr|mt|cm|pg|no","monto":numero|null,"banco":"id"|null,"casa":"id","referencia":"texto"|null,"fecha":"AAAA-MM-DD"|null,"cliente":"nombre"|null,"telefono":"numero"|null,"seguro":true|false,"varias":true|false,"duda":"texto"|null}
- monto: el valor de la operación tal cual se ve (no inventes). referencia: número de comprobante/transacción tal cual. cliente: nombre del cliente (el del chat o el titular que paga/recibe), no el del dueño (Alberto Zambrano y Yandry Zambrano son el dueño); en cs y cm pon el nombre del agente que le vende/paga. telefono: el número de celular del CLIENTE si se ve (ej. arriba en el chat de WhatsApp o Telegram), tal cual; null si no se ve. No pongas el número del dueño. seguro: false si NO entiendes bien qué pasó o dudas de la operación; en "duda" explica en una frase corta y simple qué no entiendes. varias: true si en la captura hay MÁS DE UNA transacción distinta (en ese caso pon la más reciente y explica en "duda").${texto ? `\nEl dueño escribió junto a la captura: "${String(texto).slice(0, 200)}" — si dice la operación, el monto o el banco, eso MANDA sobre lo que veas.` : ''}`;
  let err = 'no respondió';
  for (const modelo of MODELOS()) {
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: modelo, max_tokens: 1000, system: sistema, messages: [{ role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buf.toString('base64') } },
          { type: 'text', text: 'Lee esta transacción.' }] }] }),
        signal: AbortSignal.timeout(30000)
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { err = `error ${r.status}`; continue; }
      const txt = ((j.content || []).find((c) => c.type === 'text') || {}).text || '';
      const i0 = txt.indexOf('{'), i1 = txt.lastIndexOf('}');
      if (i0 < 0 || i1 <= i0) { err = 'respuesta sin datos'; console.error('Cuadre IA sin JSON (' + modelo + ', ' + (j.stop_reason || '') + '):', txt.slice(0, 300)); continue; }
      let o;
      try { o = JSON.parse(txt.slice(i0, i1 + 1)); } catch (e) { err = 'respuesta sin datos'; console.error('Cuadre IA JSON roto (' + modelo + '):', txt.slice(0, 300)); continue; }
      return {
        op: Object.keys(OPS).concat('no').includes(o.op) ? o.op : null,
        monto: Number(o.monto) > 0 ? Math.round(Number(o.monto) * 100) / 100 : null,
        banco: BANCOS.some((b) => b[0] === o.banco) ? o.banco : null,
        casa: CAJAS[o.casa] ? o.casa : 'masparley',
        referencia: o.referencia ? String(o.referencia).replace(/\s+/g, '').slice(0, 40) : '',
        fecha: /^\d{4}-\d{2}-\d{2}$/.test(String(o.fecha || '')) ? o.fecha : '',
        cliente: o.cliente ? String(o.cliente).slice(0, 60) : '',
        telefono: o.telefono ? String(o.telefono).slice(0, 30) : '',
        seguro: o.seguro !== false && o.varias !== true,
        varias: o.varias === true,
        duda: o.duda ? String(o.duda).slice(0, 200) : ''
      };
    } catch (e) { err = e.message.slice(0, 80); }
  }
  return { error: err };
}

async function bajarFoto(m) {
  const fileId = m.photo ? m.photo[m.photo.length - 1].file_id : m.document.file_id;
  const f = await H.tg('getFile', { file_id: fileId });
  const r = await fetch(`https://api.telegram.org/file/bot${H.TG_TOKEN()}/${f.file_path}`);
  if (!r.ok) throw new Error('No pude bajar la foto de Telegram');
  return Buffer.from(await r.arrayBuffer());
}

const resumen = (p) => partes(p).map(([c, t]) => `${t === 'in' ? '➕ Entra a' : '➖ Sale de'} ${nombreCuenta(c)}: $${p.monto.toFixed(2)}`).join('\n');

function teclado(id, p) {
  const fila1 = Object.keys(OPS).filter((k) => k !== p.op).map((k) => ({ text: OPS[k], callback_data: `cc:${id}:o${k}` }));
  const filas = [fila1.slice(0, 3), fila1.slice(3, 6), fila1.slice(6)];
  if (necesitaBanco(p.op)) filas.push(BANCOS.filter((b) => b[0] !== p.banco).map((b) => ({ text: '🏦 ' + b[1].replace('Banco ', ''), callback_data: `cc:${id}:b${b[0]}` })));
  filas.push([{ text: '↩️ Deshacer', callback_data: `cc:${id}:x` }]);
  return { inline_keyboard: filas.filter((f) => f.length) };
}

// Escribe (o reescribe) las filas de esta captura en el cuadre. Devuelve false si el número de comprobante ya estaba.
async function registrar(id, p) {
  const marca = 'cap:' + p.sha;
  const ahora = new Date().toISOString();
  let repetida = false;
  await H.cambiarHoja(HOJA, (filas) => {
    const otras = filas.filter((f) => String(f.transferId) !== 'cap' + id);
    if (p.ref && otras.some((f) => String(f.comprobanteNumero || '').toLowerCase() === p.ref.toLowerCase())) { repetida = true; return filas; }
    const nota = `${OPS[p.op]}${p.cliente ? ' — ' + p.cliente : ''} (captura)`;
    const nuevas = partes(p).map(([cuenta, tipo]) => ({ id: H.nuevoId(), date: p.fecha || H.hoyEC(), accountId: cuenta, type: tipo, amount: p.monto, note: nota, transferId: 'cap' + id, comprobanteNumero: p.ref || '', receiptImage: '', createdAt: ahora, createdBy: marca }));
    return [...otras, ...nuevas];
  });
  if (!repetida) p.hecho = true;
  return !repetida;
}

const lote = { reg: 0, rep: 0, ayuda: 0 };

// Cliente nuevo desde la captura: si se ve su número de celular y NO está en Clientes, se agrega solo (con su nombre).
const DUENO = () => String(process.env.TELEFONO_DUENO || '963966434').replace(/\D/g, '').slice(-9);
const sinTilde = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
// ¿Ese nombre ya está en Clientes? (todas las palabras del nombre corto aparecen en el otro, sin tildes ni mayúsculas)
function mismoNombre(a, b) {
  const x = sinTilde(a).split(' ').filter((w) => w.length > 1), y = sinTilde(b).split(' ').filter((w) => w.length > 1);
  if (!x.length || !y.length) return false;
  const [corto, largo] = x.length <= y.length ? [x, y] : [y, x];
  return corto.every((w) => largo.includes(w));
}
const PIDE_NUM = '👤 Cliente sin registrar: ';
// Solo se ve el NOMBRE (sin número) y no está en Clientes: te lo pide por Telegram. Respondes a ese mensaje con el número.
async function pedirNumero(ia) {
  const nombre = String(ia.cliente || '').trim();
  if (nombre.length < 3) return;
  const filas = await H.leerHoja('Clientes').catch(() => null);
  if (!filas || filas.some((f) => mismoNombre(f.nombre, nombre))) return;
  if (pidiendo.has(sinTilde(nombre))) return; // ya te lo pedí en este lote
  pidiendo.add(sinTilde(nombre));
  await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), parse_mode: 'HTML', text: `${PIDE_NUM}<b>${H.esc(nombre)}</b>\nNo está en Clientes y en la captura no se ve su número. <b>Respóndeme a este mensaje con su número</b> (ej. 0991234567) y lo registro. Si no es cliente, ignóralo.`, reply_markup: { force_reply: true, input_field_placeholder: 'Número de ' + nombre.slice(0, 30) } }).catch(() => {});
}
const pidiendo = new Set();
const PIDE_NOM = '👤 Cliente sin nombre: ';
// Se ve el NÚMERO pero no el nombre: queda registrado con el número y te pide el nombre por Telegram. Respondes con el nombre.
async function pedirNombre(tel) {
  if (pidiendo.has('n' + tel)) return;
  pidiendo.add('n' + tel);
  await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), parse_mode: 'HTML', text: `${PIDE_NOM}${tel}\nLo registré en Clientes, pero en la captura no se ve su nombre. <b>Respóndeme a este mensaje con su nombre</b> y lo completo.`, reply_markup: { force_reply: true, input_field_placeholder: 'Nombre del ' + tel } }).catch(() => {});
}

async function registrarCliente(ia) {
  let d = String(ia.telefono || '').replace(/\D/g, '');
  if (d.startsWith('593')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  if (!/^9\d{8}$/.test(d) || d === DUENO()) { if (!d) await pedirNumero(ia).catch(() => {}); return ''; }
  const nombre = String(ia.cliente || '').trim();
  let agregado = '', sinNombre = false;
  await H.cambiarHoja('Clientes', (filas) => {
    const ahora = new Date().toISOString();
    const yaNum = filas.find((f) => String(f.telefono || '').replace(/\D/g, '').slice(-9) === d);
    if (yaNum) {
      // Ya está por su número: si le faltaba el nombre y la captura lo trae, se completa.
      if (!String(yaNum.nombre || '').trim() && nombre.length >= 3) return filas.map((f) => f === yaNum ? { ...f, nombre, updatedAt: ahora } : f);
      if (!String(yaNum.nombre || '').trim()) sinNombre = true;
      return filas;
    }
    // Estaba registrado solo con el nombre (sin número): se le pone el número, sin duplicarlo.
    const yaNom = nombre.length >= 3 ? filas.find((f) => !String(f.telefono || '').replace(/\D/g, '') && mismoNombre(f.nombre, nombre)) : null;
    if (yaNom) { agregado = (yaNom.nombre || nombre) + ' (se completó su número)'; return filas.map((f) => f === yaNom ? { ...f, telefono: '0' + d, updatedAt: ahora } : f); }
    agregado = nombre || ('0' + d);
    sinNombre = !nombre;
    return [...filas, { id: H.nuevoId(), nombre, telefono: '0' + d, cedula: '', ciudad: '', telegramId: '', telegramUser: '', tgUserId: '', tgEstado: '', respondio: '', montoMax: 0, ultimaRecarga: '', notas: 'Registrado solo desde una captura del cuadre', origen: 'captura', createdAt: ahora, updatedAt: ahora }];
  });
  if (sinNombre) await pedirNombre('0' + d).catch(() => {});
  return agregado;
}
// La foto subida desde el panel se pone primero en tu chat del bot, para que cada respuesta quede pegada a su captura.
async function fotoAlChat(buf) {
  const fd = new FormData();
  fd.append('chat_id', H.TG_ADMIN()); fd.append('caption', '📥 Captura subida desde el panel'); fd.append('disable_notification', 'true');
  fd.append('photo', new Blob([buf], { type: 'image/jpeg' }), 'captura.jpg');
  const r = await fetch(`https://api.telegram.org/bot${H.TG_TOKEN()}/sendPhoto`, { method: 'POST', body: fd });
  const j = await r.json().catch(() => ({}));
  return j.ok ? j.result : null;
}

async function procesarFoto(m) {
  if (m.panelBuf) { const f = await fotoAlChat(m.panelBuf).catch(() => null); m.message_id = f ? f.message_id : undefined; m.chat = { id: H.TG_ADMIN() }; }
  const chat = m.chat.id;
  let notaCli = '';
  const decir = (text, extra) => H.tg('sendMessage', { chat_id: chat, parse_mode: 'HTML', text: text + notaCli, ...(m.message_id ? { reply_to_message_id: m.message_id } : {}), ...(extra || {}) }).catch((e) => console.error('Cuadre captura:', e.message));
  let buf, sha;
  try {
    buf = m.panelBuf || await bajarFoto(m);
    sha = require('crypto').createHash('sha256').update(buf).digest('hex').slice(0, 24);
  } catch (e) { lote.ayuda++; return decir('⚠️ No pude abrir esa imagen: ' + H.esc(e.message)); }
  const cuadre = await H.leerHoja(HOJA).catch(() => []);
  if (cuadre.some((f) => String(f.createdBy) === 'cap:' + sha)) return lote.rep++, decir('✅ Esta captura ya estaba registrada en el cuadre. No la sumé otra vez.');
  const ia = await leerConIA(buf, m.caption || '');
  if (!ia.error && !DEL_DUENO.includes(ia.op) && ia.op !== 'no') {
    const nuevo = await registrarCliente(ia).catch((e) => { console.error('Cliente desde captura:', e.message); return ''; });
    if (nuevo) notaCli = `\n👤 Cliente nuevo registrado en Clientes: <b>${H.esc(nuevo)}</b>`;
  }
  if (ia.error) return lote.ayuda++, decir(`⚠️ La IA no pudo leer la captura (${H.esc(ia.error)}). Regístrala en el panel → Cuadre.`);
  if (ia.op === 'no') return lote.ayuda++, decir('🤔 Eso no parece una transacción. Si lo es, mándala otra vez con un texto, ej: <i>recarga 20 pichincha</i>.');
  if (!ia.monto) return lote.ayuda++, decir('🤔 No pude leer el monto. Mándala otra vez con el monto escrito, ej: <i>recarga 20 pichincha</i>.');
  // ¿Ya está en el cuadre por su número de comprobante?
  const ref = (ia.referencia || '').toLowerCase();
  if (ref.length >= 5 && cuadre.some((f) => String(f.comprobanteNumero || '').toLowerCase() === ref)) return lote.rep++, decir(`✅ El comprobante ${H.esc(ia.referencia)} ya estaba en el cuadre. No lo sumé otra vez.`);
  // ¿Es el pago de un stake/VIP que entró por el registro y ya se acreditó con el botón?
  const huellasPago = await H.leerHoja('Comprobantes').catch(() => []);
  const pago = ref.length >= 5 ? huellasPago.find((f) => String(f.ref || '').toLowerCase() === ref && (f.tipo === 'stake' || f.tipo === 'vip')) : null;
  if (pago) {
    const marca = 'auto:' + (pago.tipo === 'vip' ? 'vp' : 'st') + pago.registroId;
    if (cuadre.some((f) => String(f.createdBy) === marca)) return lote.rep++, decir(`✅ Es el pago de ${pago.tipo === 'vip' ? 'VIP' : 'stake'} de ${H.esc(pago.nombre || 'un cliente')} y ya estaba acreditado. No lo sumé otra vez.`);
    ia.op = 'pg';
  }
  const id = require('crypto').randomBytes(5).toString('hex');
  const p = { sha, monto: ia.monto, banco: ia.banco, casa: ia.casa, op: ia.op || 'rc', ref: ia.referencia || '', fecha: ia.fecha && ia.fecha <= H.hoyEC() ? ia.fecha : '', cliente: ia.cliente, hecho: false, ts: Date.now() };
  pendientes.set(id, p);
  for (const [k, v] of pendientes) if (Date.now() - v.ts > 3 * 86400000) pendientes.delete(k);
  if (!ia.seguro) { // no entendió bien la situación: no registra nada y te pregunta
    lote.ayuda++;
    const ops = Object.keys(OPS).map((k) => ({ text: OPS[k], callback_data: `cc:${id}:o${k}` }));
    return decir(`🤔 <b>No entendí bien esta captura</b> ($${p.monto.toFixed(2)}${p.cliente ? ' · ' + H.esc(p.cliente) : ''}).\n${H.esc(ia.duda || (ia.varias ? 'Veo más de una transacción.' : 'No sé qué operación fue.'))}${ia.varias ? '\nSi son varias, mándalas por separado o escribe cuál es junto a la foto.' : ''}\n¿Qué fue? (todavía no registré nada)`, { reply_markup: { inline_keyboard: [ops.slice(0, 3), ops.slice(3, 6), ops.slice(6, 9), [{ text: '↩️ No registrar', callback_data: `cc:${id}:x` }]] } });
  }
  if (necesitaBanco(p.op) && !p.banco) {
    lote.ayuda++;
    return decir(`💰 <b>${OPS[p.op]}</b> — $${p.monto.toFixed(2)}${p.cliente ? '\n👤 ' + H.esc(p.cliente) : ''}\n¿En qué banco fue?`, { reply_markup: { inline_keyboard: [BANCOS.slice(0, 2), BANCOS.slice(2)].map((f) => f.map((b) => ({ text: b[1], callback_data: `cc:${id}:b${b[0]}` }))).concat([[{ text: '↩️ No registrar', callback_data: `cc:${id}:x` }]]) } });
  }
  if (!(await registrar(id, p))) return lote.rep++, decir('✅ Ese comprobante ya estaba en el cuadre. No lo sumé otra vez.');
  lote.reg++;
  return decir(`🧾 <b>${OPS[p.op]}</b> — $${p.monto.toFixed(2)}${p.cliente ? ' · ' + H.esc(p.cliente) : ''}\n${resumen(p)}\n<i>Si algo no es así, toca abajo.</i>`, { reply_markup: teclado(id, p) });
}

let cola = Promise.resolve(), enCola = 0, timerLote = null;
// Cuando mandas varias capturas seguidas (ej. 10), al terminar todas te llega un resumen del lote.
function cerrarLote() {
  clearTimeout(timerLote);
  timerLote = setTimeout(() => {
    if (enCola) return;
    const total = lote.reg + lote.rep + lote.ayuda;
    if (total >= 2) H.tg('sendMessage', { chat_id: H.TG_ADMIN(), parse_mode: 'HTML', text: `📦 <b>Lote de ${total} capturas</b>\n✅ ${lote.reg} registradas en el cuadre` + (lote.rep ? `\n🔁 ${lote.rep} ya estaban (no se sumaron)` : '') + (lote.ayuda ? `\n🤔 ${lote.ayuda} necesitan que me digas qué fue (arriba, con botones)` : '') }).catch(() => {});
    lote.reg = lote.rep = lote.ayuda = 0;
    pidiendo.clear();
  }, 4000);
}
function encolar(m) {
  enCola++; clearTimeout(timerLote);
  cola = cola.then(() => procesarFoto(m)).catch((e) => { lote.ayuda++; console.error('Cuadre captura:', e.message); }).then(() => { enCola--; if (!enCola) cerrarLote(); }); // de una en una, sin frenar al bot
}

function montar(stakes, app, { requireApiKey } = {}) {
  H = stakes;
  // Capturas subidas desde el panel (Cuadre → Subir capturas): entran a la misma cola; las respuestas llegan a tu Telegram.
  if (app) app.post('/cuadre/captura', requireApiKey, (req, res) => {
    const b = req.body || {};
    const m = /^data:image\/[a-z]+;base64,(.+)$/i.exec(String(b.imagen || '')) || [null, String(b.imagen || '')];
    const buf = Buffer.from(m[1] || '', 'base64');
    if (buf.length < 2000) return res.status(400).json({ error: 'Esa imagen no se pudo leer.' });
    encolar({ panelBuf: buf, caption: String(b.texto || '').slice(0, 200) });
    res.json({ ok: true, enCola });
  });
  H.hooks.push(async (u) => {
    const m = u.message;
    if (!m || !m.chat || String(m.chat.id) !== H.TG_ADMIN()) return;
    const rt = m.reply_to_message;
    if (rt && rt.from && rt.from.is_bot && String(rt.text || '').startsWith(PIDE_NUM.trim()) && m.text) {
      const nombre = String(rt.text).slice(PIDE_NUM.trim().length).split('\n')[0].trim();
      let d = String(m.text).replace(/\D/g, '');
      if (d.startsWith('593')) d = d.slice(3);
      if (d.startsWith('0')) d = d.slice(1);
      if (!/^9\d{8}$/.test(d)) { await H.tg('sendMessage', { chat_id: m.chat.id, reply_to_message_id: m.message_id, text: '🤔 Ese número no parece un celular. Respóndeme otra vez al mensaje del cliente con el número, ej. 0991234567.' }).catch(() => {}); return; }
      let ya = null;
      await H.cambiarHoja('Clientes', (filas) => {
        ya = filas.find((f) => String(f.telefono || '').replace(/\D/g, '').slice(-9) === d) || null;
        if (ya) return filas;
        const ahora = new Date().toISOString();
        return [...filas, { id: H.nuevoId(), nombre, telefono: '0' + d, cedula: '', ciudad: '', telegramId: '', telegramUser: '', tgUserId: '', tgEstado: '', respondio: '', montoMax: 0, ultimaRecarga: '', notas: 'Registrado desde una captura del cuadre (número dado por Telegram)', origen: 'captura', createdAt: ahora, updatedAt: ahora }];
      });
      pidiendo.delete(sinTilde(nombre));
      await H.tg('sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', reply_to_message_id: m.message_id, text: ya ? `ℹ️ Ese número ya estaba en Clientes como <b>${H.esc(ya.nombre || '0' + d)}</b>. No lo dupliqué.` : `✅ <b>${H.esc(nombre)}</b> registrado en Clientes con el 0${d}.` }).catch(() => {});
      return;
    }
    if (rt && rt.from && rt.from.is_bot && String(rt.text || '').startsWith(PIDE_NOM.trim()) && m.text) {
      const d = String(rt.text).slice(PIDE_NOM.trim().length).split('\n')[0].replace(/\D/g, '').slice(-9);
      const nombre = String(m.text).replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!/^9\d{8}$/.test(d) || nombre.length < 2) { await H.tg('sendMessage', { chat_id: m.chat.id, reply_to_message_id: m.message_id, text: '🤔 No entendí. Respóndeme otra vez al mensaje del cliente solo con su nombre.' }).catch(() => {}); return; }
      let hecho = false;
      await H.cambiarHoja('Clientes', (filas) => filas.map((f) => {
        if (String(f.telefono || '').replace(/\D/g, '').slice(-9) !== d) return f;
        hecho = true;
        return { ...f, nombre, updatedAt: new Date().toISOString() };
      }));
      pidiendo.delete('n0' + d);
      await H.tg('sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML', reply_to_message_id: m.message_id, text: hecho ? `✅ Listo: el 0${d} quedó como <b>${H.esc(nombre)}</b> en Clientes.` : `⚠️ No encontré el 0${d} en Clientes. Regístralo en el panel → Clientes.` }).catch(() => {});
      return;
    }
    const esImagen = (m.photo && m.photo.length) || (m.document && /^image\//.test(String(m.document.mime_type || '')));
    if (!esImagen || /^\//.test(String(m.caption || ''))) return;
    encolar(m);
  });
  H.manejadores.cc = async (cq, [id, accion]) => {
    const p = pendientes.get(id);
    const editar = (text, markup) => cq.message && H.tg('editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, parse_mode: 'HTML', text, reply_markup: markup || { inline_keyboard: [] } }).catch(() => {});
    if (!p) { await H.tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'Se reinició el bot: manda la captura otra vez o corrígelo en el panel.', show_alert: true }).catch(() => {}); return; }
    if (accion === 'x') {
      if (p.hecho) await H.cambiarHoja(HOJA, (filas) => filas.filter((f) => String(f.transferId) !== 'cap' + id));
      pendientes.delete(id);
      await H.tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'Quitado del cuadre' }).catch(() => {});
      return editar(`↩️ <s>${OPS[p.op]} — $${p.monto.toFixed(2)}</s>\nNo quedó en el cuadre.`);
    }
    if (accion[0] === 'o' && OPS[accion.slice(1)]) p.op = accion.slice(1);
    if (accion[0] === 'b' && BANCOS.some((b) => b[0] === accion.slice(1))) p.banco = accion.slice(1);
    if (necesitaBanco(p.op) && !p.banco) {
      await H.tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'Elige el banco' }).catch(() => {});
      return editar(`💰 <b>${OPS[p.op]}</b> — $${p.monto.toFixed(2)}\n¿En qué banco fue?`, { inline_keyboard: [BANCOS.map((b) => ({ text: b[1].replace('Banco ', ''), callback_data: `cc:${id}:b${b[0]}` })), [{ text: '↩️ No registrar', callback_data: `cc:${id}:x` }]] });
    }
    const ok = await registrar(id, p);
    await H.tg('answerCallbackQuery', { callback_query_id: cq.id, text: ok ? '✅ Cuadre actualizado' : 'Ese comprobante ya estaba' }).catch(() => {});
    if (ok) await editar(`🧾 <b>${OPS[p.op]}</b> — $${p.monto.toFixed(2)}${p.cliente ? ' · ' + H.esc(p.cliente) : ''}\n${resumen(p)}\n<i>Si algo no es así, toca abajo.</i>`, teclado(id, p));
  };
}

module.exports = { montar, partes };
