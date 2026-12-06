// Clientes (dic-2026): base de clientes del panel + difusión masiva por TELEGRAM.
//
// Telegram NO deja que un bot le escriba a un número de teléfono: solo a quien ya abrió el bot.
// Por eso cada cliente se "conecta" una sola vez:
//   1. Le mandas el link  https://t.me/<bot>?start=cliente  (el panel lo copia con un botón).
//   2. El cliente toca INICIAR y luego "Compartir mi número".
//   3. El bot lo busca en la hoja "Clientes" por teléfono: si ya está, le guarda su Telegram; si no
//      está, lo crea (con su nombre de Telegram) para que tú le pongas el monto en el panel.
// Los ex-miembros VIP que activaron los avisos ya tienen su Telegram guardado (el panel lo copia).
//
// Difusión: el panel manda texto (y foto opcional) + la lista de ids de Telegram. El bot responde al
// instante y los va mandando de a poco (Telegram permite ~30 por segundo); al terminar te avisa por
// Telegram cuántos llegaron. Nada se manda solo: solo cuando tú tocas "Enviar" en el panel.

let H = null;
const HOJA = 'Clientes';

const ultimos9 = (s) => String(s || '').replace(/\D/g, '').slice(-9);
// "+593 99 123 4567" / "593991234567" / "0991234567" -> "0991234567"
function telefonoEC(s) {
  const d = String(s || '').replace(/\D/g, '');
  if (d.startsWith('593') && d.length === 12) return '0' + d.slice(3);
  return d;
}
// *negrita* de WhatsApp -> <b>negrita</b> de Telegram (lo demás se escapa).
const aHtml = (t) => H.esc(t).replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/_([^_\n]+)_/g, '<i>$1</i>');

let botUser = '';
async function usuarioBot() {
  if (botUser) return botUser;
  const me = await H.tg('getMe', {});
  botUser = me.username || '';
  return botUser;
}

async function conectar(from, contacto) {
  const tel = telefonoEC(contacto.phone_number);
  const nombreTg = `${from.first_name || ''} ${from.last_name || ''}`.trim();
  const ahora = new Date().toISOString();
  let resultado = 'nuevo', nombre = nombreTg;
  await H.cambiarHoja(HOJA, (filas) => {
    let i = filas.findIndex((f) => String(f.telegramId || '') === String(from.id));
    if (i < 0) i = filas.findIndex((f) => ultimos9(f.telefono) && ultimos9(f.telefono) === ultimos9(tel));
    if (i >= 0) {
      resultado = 'existente'; nombre = filas[i].nombre || nombreTg;
      const copia = filas.slice();
      copia[i] = { ...filas[i], telegramId: String(from.id), telegramUser: from.username || filas[i].telegramUser || '', tgEstado: '', telefono: filas[i].telefono || tel, updatedAt: ahora };
      return copia;
    }
    return [...filas, { id: H.nuevoId(), nombre: nombreTg, telefono: tel, cedula: '', ciudad: '', telegramId: String(from.id), telegramUser: from.username || '', montoMax: 0, notas: 'Se conectó solo por Telegram', origen: 'telegram', createdAt: ahora, updatedAt: ahora }];
  });
  return { resultado, nombre, tel };
}

let enviando = false;
let cuenta = null; // ./cuenta-tg (cuenta normal de Telegram PAYWIN)

// Manda por el BOT a un chat. Lanza error si falla.
let fileIdBot = '';
async function enviarBot(id, caption, imagen) {
  if (imagen && (imagen.base64 || imagen.url)) {
    if (fileIdBot || imagen.url) {
      await H.tg('sendPhoto', { chat_id: id, photo: fileIdBot || imagen.url, ...(caption ? { caption: caption.slice(0, 1024), parse_mode: 'HTML' } : {}) });
    } else {
      const fd = new FormData();
      fd.append('chat_id', String(id));
      if (caption) { fd.append('caption', caption.slice(0, 1024)); fd.append('parse_mode', 'HTML'); }
      fd.append('photo', new Blob([Buffer.from(imagen.base64, 'base64')], { type: imagen.mediaType || 'image/jpeg' }), 'promo.jpg');
      const r = await fetch(`https://api.telegram.org/bot${H.TG_TOKEN()}/sendPhoto`, { method: 'POST', body: fd });
      const j = await r.json().catch(() => ({}));
      if (!j.ok) throw new Error(j.description || 'Telegram sendPhoto ' + r.status);
      const fotos = j.result && j.result.photo; if (fotos && fotos.length) fileIdBot = fotos[fotos.length - 1].file_id;
    }
    if (caption.length > 1024) await H.tg('sendMessage', { chat_id: id, text: caption, parse_mode: 'HTML' });
  } else {
    await H.tg('sendMessage', { chat_id: id, text: caption, parse_mode: 'HTML', disable_web_page_preview: true });
  }
}

// destinos: [{ id, nombre, telefono, telegramId, tgUserId }]
// 1) los que tienen el bot -> por el bot (rápido)   2) los demás -> por la cuenta PAYWIN (despacio)
// Busca el Telegram de cada cliente en lo que ya sabemos: Clientes, registros de stake (entroId = con qué cuenta entró al
// canal), registros y miembros VIP, y miembros de los canales (su @usuario). Así la cuenta PAYWIN llega aunque oculten su número.
async function enriquecer(destinos) {
  const hojas = ['Clientes', 'RegistrosStake', 'RegistrosVip', 'VIPs', 'CanalMiembros'];
  const [cli, rs, rv, vips, mi] = await Promise.all(hojas.map((h) => H.leerHoja(h).catch(() => [])));
  const u9 = (t) => String(t || '').replace(/\D/g, '').slice(-9);
  const porTel = new Map();
  const add = (tel, id) => { const k = u9(tel), i = String(id || '').replace(/\D/g, ''); if (k.length === 9 && i.length >= 5 && !porTel.has(k)) porTel.set(k, i); };
  rs.forEach((f) => add(f.telefono, f.entroId)); rv.forEach((f) => add(f.telefono, f.telegramId)); vips.forEach((f) => add(f.contact, f.telegramId));
  const cliPorId = new Map(cli.map((c) => [String(c.id), c]));
  const usuario = new Map(mi.filter((m) => m.usuario).map((m) => [String(m.userId), String(m.usuario)]));
  let n = 0;
  for (const d of destinos) {
    const c = cliPorId.get(String(d.id)) || {};
    const id = String(c.telegramId || '').replace(/\D/g, '') || porTel.get(u9(d.telefono)) || '';
    if (id) { d.tgIdConocido = id; n++; }
    const us = String(c.telegramUser || '').replace(/^@/, '') || (id && usuario.get(id)) || '';
    if (us) d.tgUsuario = us;
  }
  return n;
}

async function difundir({ texto, imagen, destinos, titulo }) {
  enviando = true; fileIdBot = '';
  if (cuenta) cuenta.empezarDifusion();
  const caption = aHtml(texto || '');
  let porBot = 0, porCuenta = 0, botNo = 0;
  const notg = [], fallidos = [], sinNumero = [], marcar = new Map(); // id cliente -> cambios
  let frenada = '';
  try {
    const paraCuenta = [];
    for (const d of destinos) {
      if (!d.telegramId) { paraCuenta.push(d); continue; }
      try { await enviarBot(d.telegramId, caption, imagen); porBot++; }
      catch (e) {
        if (/Too Many Requests/i.test(e.message)) await new Promise((r) => setTimeout(r, 5000));
        // nunca le escribió al bot, lo bloqueó o borró su cuenta: el bot ya no le puede escribir (sale en "📲 Manual" del panel)
        else if (d.id && /forbidden|chat not found|blocked|deactivated|initiate conversation/i.test(e.message)) { marcar.set(d.id, { tgEstado: 'botno' }); botNo++; }
        paraCuenta.push(d); // lo bloqueó o borró el chat: se intenta por la cuenta
      }
      await new Promise((r) => setTimeout(r, 60));
    }
    const hayCuenta = cuenta && cuenta.estado().conectada;
    if (hayCuenta) {
      await enriquecer(paraCuenta).catch((e) => console.error('Enriquecer:', e.message));
      await cuenta.calentar().catch(() => {});
      await cuenta.resolverLote(paraCuenta).catch((e) => console.error('Lote:', e.message));
    }
    for (let i = 0; i < paraCuenta.length; i++) {
      const d = paraCuenta[i];
      if (!d.telefono && !d.tgUserId) { sinNumero.push(d); continue; }
      if (!hayCuenta) { fallidos.push(d); continue; }
      const r = await cuenta.enviarA(d, { texto, imagen });
      if (r.ok) { porCuenta++; if (d.id && r.userId) marcar.set(d.id, { tgUserId: r.userId, tgEstado: 'cuenta' }); }
      else if (r.motivo === 'notg') { notg.push(d); if (d.id) marcar.set(d.id, { tgEstado: 'notg' }); }
      else if (r.motivo === 'frenada') { frenada = r.error; fallidos.push(...paraCuenta.slice(i)); break; }
      else fallidos.push(d);
      if (r.ok && i < paraCuenta.length - 1) await cuenta.pausaCuenta(); // sin pausa si no se mandó nada (no tiene Telegram)
    }
    if (marcar.size) {
      const ahora = new Date().toISOString();
      await H.cambiarHoja(HOJA, (filas) => filas.map((f) => marcar.has(String(f.id)) ? { ...f, ...marcar.get(String(f.id)), updatedAt: ahora } : f)).catch((e) => console.error('Marcar clientes:', e.message));
    }
  } finally { enviando = false; }
  const total = destinos.length;
  const sinCuenta = !(cuenta && cuenta.estado().conectada) && fallidos.length;
  const t = `📣 <b>Difusión masiva${titulo ? ' — ' + H.esc(titulo) : ''}</b>\n✅ Llegó a ${porBot + porCuenta} de ${total}` +
    (porBot ? `\n🤖 ${porBot} por el bot` : '') + (porCuenta ? `\n👤 ${porCuenta} por la cuenta PAYWIN` : '') + (botNo && !(cuenta && cuenta.estado().conectada) ? `\n🚫 A ${botNo} el bot no les puede escribir (nunca le escribieron o lo bloquearon): usa 📲 Manual` : '') +
    (notg.length ? `\n📵 ${notg.length} no tienen Telegram con ese número (o no dejan que los encuentren): mándales por WhatsApp con 📲 Manual en la difusión` : '') +
    (sinNumero.length ? `\n☎️ ${sinNumero.length} no tienen número guardado` : '') +
    (fallidos.length ? `\n⚠️ ${fallidos.length} no se mandaron${sinCuenta ? ': la cuenta de Telegram PAYWIN no está conectada (panel → Clientes)' : ''}` : '') +
    (frenada ? `\n🛑 ${H.esc(frenada)}` : '');
  await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), parse_mode: 'HTML', text: t }).catch(() => {});
  return { porBot, porCuenta };
}

function montar(app, helpers, { requireApiKey }) {
  H = helpers;
  cuenta = require('./cuenta-tg');
  cuenta.montar(app, helpers, { requireApiKey });

  // Escucha: /start cliente  y  el contacto compartido
  H.hooks.push(async (u) => {
    const m = u.message;
    if (!m || !m.chat || m.chat.type !== 'private' || !m.from) return;
    if (typeof m.text === 'string' && /^\/start\s+cliente$/i.test(m.text.trim())) {
      await H.tg('sendMessage', {
        chat_id: m.chat.id,
        text: '👋 ¡Hola! Soy el bot de PAYWIN.\n\nToca el botón de abajo 👇 para compartir tu número y quedar registrado. Aquí te llegarán las promociones.',
        reply_markup: { keyboard: [[{ text: '📲 Compartir mi número', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true }
      }).catch(() => {});
      return;
    }
    if (m.contact && String(m.contact.user_id || '') === String(m.from.id)) {
      try {
        const r = await conectar(m.from, m.contact);
        await H.tg('sendMessage', { chat_id: m.chat.id, text: '✅ ¡Listo! Ya estás registrado en PAYWIN. Por aquí te llegarán las promociones. 🔥', reply_markup: { remove_keyboard: true } }).catch(() => {});
        if (r.resultado === 'nuevo') await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), parse_mode: 'HTML', text: `👤 <b>Cliente conectado a Telegram</b>${r.resultado === 'nuevo' ? ' (nuevo)' : ''}\n${H.esc(r.nombre)} · ${H.esc(r.tel)}${r.resultado === 'nuevo' ? '\nPonle su monto en el panel → Clientes.' : ''}` }).catch(() => {});
      } catch (e) {
        console.error('Conectar cliente:', e.message);
        await H.tg('sendMessage', { chat_id: m.chat.id, text: '⚠️ No pude registrarte ahora. Inténtalo otra vez en un rato.', reply_markup: { remove_keyboard: true } }).catch(() => {});
      }
    }
  });

  app.get('/clientes/info', requireApiKey, async (req, res) => {
    try { const u = await usuarioBot(); res.json({ ok: true, bot: u, link: u ? `https://t.me/${u}?start=cliente` : '', enviando }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/clientes/difusion', requireApiKey, async (req, res) => {
    const b = req.body || {};
    const limpio = (x) => String(x || '').replace(/\D/g, '');
    let destinos = Array.isArray(b.destinos) ? b.destinos.map((d) => ({ id: String(d.id || ''), nombre: String(d.nombre || ''), telefono: String(d.telefono || ''), telegramId: limpio(d.telegramId), tgUserId: limpio(d.tgUserId) }))
      : (Array.isArray(b.ids) ? b.ids : []).map((x) => ({ id: '', nombre: '', telefono: '', telegramId: limpio(x), tgUserId: '' })); // panel viejo
    const vistos = new Set();
    destinos = destinos.filter((d) => { const k = d.telegramId || d.tgUserId || limpio(d.telefono).slice(-9) || d.id; if (!k || vistos.has(k)) return false; vistos.add(k); return true; });
    if (!destinos.length) return res.status(400).json({ error: 'No hay clientes en esa lista.' });
    if (!String(b.texto || '').trim() && !(b.imagen && (b.imagen.base64 || b.imagen.url))) return res.status(400).json({ error: 'Falta el mensaje.' });
    if (enviando) return res.status(409).json({ error: 'Todavía estoy mandando la difusión anterior. Espera a que te llegue el resumen por Telegram.' });
    const porCuenta = destinos.filter((d) => !d.telegramId).length;
    res.json({ ok: true, total: destinos.length, porBot: destinos.length - porCuenta, porCuenta, cuentaConectada: !!(cuenta && cuenta.estado().conectada) });
    difundir({ texto: String(b.texto || ''), imagen: b.imagen || null, destinos, titulo: String(b.titulo || '') })
      .catch((e) => { enviando = false; H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: '⚠️ La difusión a clientes se cortó: ' + e.message }).catch(() => {}); });
  });
}

module.exports = { montar };
