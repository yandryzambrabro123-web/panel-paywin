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
      copia[i] = { ...filas[i], telegramId: String(from.id), telegramUser: from.username || filas[i].telegramUser || '', telefono: filas[i].telefono || tel, updatedAt: ahora };
      return copia;
    }
    return [...filas, { id: H.nuevoId(), nombre: nombreTg, telefono: tel, cedula: '', ciudad: '', telegramId: String(from.id), telegramUser: from.username || '', montoMax: 0, notas: 'Se conectó solo por Telegram', origen: 'telegram', createdAt: ahora, updatedAt: ahora }];
  });
  return { resultado, nombre, tel };
}

let enviando = false;
async function difundir({ texto, imagen, ids, titulo }) {
  enviando = true;
  let ok = 0; const bloqueados = [], fallidos = [];
  const caption = aHtml(texto || '');
  // la foto se sube UNA vez; las demás veces se reusa su file_id (más rápido y no gasta datos)
  let fileId = '';
  try {
    for (const id of ids) {
      try {
        if (imagen && (imagen.base64 || imagen.url)) {
          if (fileId || imagen.url) {
            await H.tg('sendPhoto', { chat_id: id, photo: fileId || imagen.url, ...(caption ? { caption: caption.slice(0, 1024), parse_mode: 'HTML' } : {}) });
          } else {
            const fd = new FormData();
            fd.append('chat_id', String(id));
            if (caption) { fd.append('caption', caption.slice(0, 1024)); fd.append('parse_mode', 'HTML'); }
            fd.append('photo', new Blob([Buffer.from(imagen.base64, 'base64')], { type: imagen.mediaType || 'image/jpeg' }), 'promo.jpg');
            const r = await fetch(`https://api.telegram.org/bot${H.TG_TOKEN()}/sendPhoto`, { method: 'POST', body: fd });
            const j = await r.json().catch(() => ({}));
            if (!j.ok) throw new Error(j.description || 'Telegram sendPhoto ' + r.status);
            const fotos = j.result && j.result.photo; if (fotos && fotos.length) fileId = fotos[fotos.length - 1].file_id;
          }
          if (caption.length > 1024) await H.tg('sendMessage', { chat_id: id, text: caption, parse_mode: 'HTML' });
        } else {
          await H.tg('sendMessage', { chat_id: id, text: caption, parse_mode: 'HTML', disable_web_page_preview: true });
        }
        ok++;
      } catch (e) {
        if (/blocked|deactivated|chat not found|Forbidden/i.test(e.message)) bloqueados.push(id); else fallidos.push(id);
        if (/Too Many Requests/i.test(e.message)) await new Promise((r) => setTimeout(r, 5000));
      }
      await new Promise((r) => setTimeout(r, 60)); // ~16 por segundo, lejos del límite de Telegram
    }
  } finally { enviando = false; }
  const t = `📣 <b>Difusión a clientes${titulo ? ' — ' + H.esc(titulo) : ''}</b>\n✅ Llegó a ${ok} de ${ids.length}` +
    (bloqueados.length ? `\n🚫 ${bloqueados.length} bloquearon al bot o borraron su Telegram` : '') +
    (fallidos.length ? `\n⚠️ ${fallidos.length} fallaron por otro motivo` : '');
  await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), parse_mode: 'HTML', text: t }).catch(() => {});
  return { ok, bloqueados, fallidos };
}

function montar(app, helpers, { requireApiKey }) {
  H = helpers;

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
        await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), parse_mode: 'HTML', text: `👤 <b>Cliente conectado a Telegram</b>${r.resultado === 'nuevo' ? ' (nuevo)' : ''}\n${H.esc(r.nombre)} · ${H.esc(r.tel)}${r.resultado === 'nuevo' ? '\nPonle su monto en el panel → Clientes.' : ''}` }).catch(() => {});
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
    const ids = Array.from(new Set((Array.isArray(b.ids) ? b.ids : []).map((x) => String(x).replace(/\D/g, '')).filter(Boolean)));
    if (!ids.length) return res.status(400).json({ error: 'No hay clientes con Telegram conectado en esa lista.' });
    if (!String(b.texto || '').trim() && !(b.imagen && (b.imagen.base64 || b.imagen.url))) return res.status(400).json({ error: 'Falta el mensaje.' });
    if (enviando) return res.status(409).json({ error: 'Todavía estoy mandando la difusión anterior. Espera a que te llegue el resumen por Telegram.' });
    res.json({ ok: true, total: ids.length });
    difundir({ texto: String(b.texto || ''), imagen: b.imagen || null, ids, titulo: String(b.titulo || '') })
      .catch((e) => H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: '⚠️ La difusión a clientes se cortó: ' + e.message }).catch(() => {}));
  });
}

module.exports = { montar };
