// Canales privados de TELEGRAM: "Stake de pago" y "Regalito del día".
//
// Configuración (una sola vez): crea cada canal privado y agrega al bot como ADMINISTRADOR
// (publicar, borrar mensajes, invitar por enlace, banear usuarios). El bot detecta el canal solo por su
// nombre (que contenga "stake" o "regalito") y te avisa por Telegram. Si el nombre no coincide, escribe
// /canalstake o /canalregalito dentro del canal.
//
// Qué hace:
//   - Publica fotos/textos en el canal (desde el panel).
//   - Crea un link de UN SOLO USO por cliente aprobado, con el nombre del canal/fecha.
//   - Anota los miembros que entran y los mensajes del canal.
//   - "Vaciar" (solo cuando TÚ lo pides desde el panel): saca a los miembros y borra el contenido anotado.
//     Nunca se vacía solo.

let H = null;

const HOJA_CANALES = 'CanalesTg';
const HOJA_MSGS = 'CanalMsgs';
const HOJA_MIEMBROS = 'CanalMiembros';
const CLAVES = ['stake', 'regalito'];
const MAX_MSGS = 3000;
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

const aHtml = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\*([^*\n]+)\*/g, '<b>$1</b>');
const claveDeTitulo = (t) => (/regalito/i.test(t || '') ? 'regalito' : /stake/i.test(t || '') ? 'stake' : '');

async function canalDe(clave) {
  const fila = (await H.leerHoja(HOJA_CANALES)).find((f) => f.clave === clave);
  return fila && fila.chatId ? fila : null;
}
async function guardarCanal(clave, chat) {
  await H.cambiarHoja(HOJA_CANALES, (filas) => {
    const previo = filas.find((f) => f.clave === clave);
    // si es el mismo canal se conserva lo que ya tenía (por ejemplo, que ya tiene su foto de perfil)
    const mismo = previo && String(previo.chatId) === String(chat.id) ? previo : {};
    return [...filas.filter((f) => f.clave !== clave), { ...mismo, clave, chatId: String(chat.id), titulo: chat.title || '', actualizado: new Date().toISOString() }];
  });
}

// Foto de perfil de cada canal (assets/canal-stake.png y assets/canal-regalito.png). Se pone una sola vez por canal
// (queda anotado en la hoja CanalesTg) y se reintenta sola cada pocos minutos si falla; el bot necesita ser administrador
// con permiso para "cambiar la información del canal". Si no puede, le avisa al jefe una sola vez.
const FOTO_VERSION = 'v1';
const avisadoFoto = {};
async function aplicarFotos() {
  const fs = require('fs'), path = require('path');
  for (const f of await H.leerHoja(HOJA_CANALES)) {
    if (!CLAVES.includes(f.clave) || !f.chatId || f.foto === FOTO_VERSION) continue;
    try {
      const archivo = path.join(__dirname, 'assets', `canal-${f.clave}.png`);
      const fd = new FormData();
      fd.append('chat_id', String(f.chatId));
      fd.append('photo', new Blob([fs.readFileSync(archivo)], { type: 'image/png' }), 'foto.png');
      const r = await fetch(`https://api.telegram.org/bot${H.TG_TOKEN()}/setChatPhoto`, { method: 'POST', body: fd });
      const j = await r.json().catch(() => ({}));
      if (!j.ok) throw new Error(j.description || r.status);
      await H.cambiarHoja(HOJA_CANALES, (filas) => filas.map((x) => x.clave === f.clave ? { ...x, foto: FOTO_VERSION } : x));
      await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: `🖼 Le puse la foto de perfil al canal de ${f.clave === 'stake' ? 'stake de pago' : 'regalito'}.` }).catch(() => {});
    } catch (e) {
      console.error('Foto del canal', f.clave + ':', e.message);
      if (!avisadoFoto[f.clave]) {
        avisadoFoto[f.clave] = true;
        await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: `⚠️ No pude poner la foto de perfil al canal de ${f.clave === 'stake' ? 'stake de pago' : 'regalito'}: ${e.message}.\nRevisa que el bot sea administrador del canal con permiso para "Cambiar información del canal". Lo reintento solo.` }).catch(() => {});
      }
    }
  }
}
async function anotarMsg(chatId, msgId) {
  if (!chatId || !msgId) return;
  await H.cambiarHoja(HOJA_MSGS, (filas) => {
    if (filas.some((f) => String(f.chatId) === String(chatId) && String(f.msgId) === String(msgId))) return filas;
    return [...filas, { chatId: String(chatId), msgId: String(msgId), at: new Date().toISOString() }].slice(-MAX_MSGS);
  });
}

// Link de un solo uso para un cliente. Devuelve '' si el canal no está configurado.
// Sin "pedir ingreso": el jefe ya aprobó al registrarlo, así que la persona entra de una (el link sirve a 1 sola persona).
async function linkUnico(clave, nombre) {
  const c = await canalDe(clave);
  if (!c) return '';
  const r = await H.tg('createChatInviteLink', { chat_id: c.chatId, member_limit: 1, expire_date: Math.floor(Date.now() / 1000) + 72 * 3600, name: String(nombre || c.titulo || clave).slice(0, 32) });
  return r.invite_link || '';
}

// Link de WhatsApp para abrir el chat de ese número (Ecuador).
function waLink(tel) {
  let d = String(tel || '').replace(/\D/g, '');
  if (d.length < 9) return '';
  if (d.startsWith('593')) return 'https://wa.me/' + d;
  if (d.startsWith('0')) d = d.slice(1);
  return 'https://wa.me/593' + d;
}

// Al aprobar un registro: crea (o reutiliza) su link de un solo uso y se lo manda al jefe con el teléfono,
// para que pueda pasárselo por WhatsApp aunque la persona ya haya cerrado la página. No manda nada al cliente.
async function avisarLinkAprobado(clave, hoja, reg, extra) {
  extra = extra || {};
  try {
    const c = await canalDe(clave);
    if (!c || !reg) return;
    const fila = (await H.leerHoja(hoja)).find((f) => String(f.id) === String(reg.id)) || reg;
    let unico = fila.linkUnico || '';
    if (!unico) {
      const nombre = `${clave === 'stake' ? 'Stake' : 'Regalito'} ${fila.day || H.hoyEC()} ${fila.nombre || ''}`.trim();
      unico = await linkUnico(clave, nombre);
      if (unico) await H.cambiarHoja(hoja, (filas) => filas.map((f) => String(f.id) === String(fila.id) ? { ...f, linkUnico: unico } : f));
    }
    if (!unico || extra.silencioso) return; // silencioso: solo deja el link guardado, sin avisar al jefe
    const quien = `${fila.nombre || ''} ${fila.apellido || ''}`.trim() || 'cliente';
    const wa = waLink(fila.telefono);
    let texto = `🔗 <b>${H.esc(quien)}</b> — ${clave === 'stake' ? 'stake de pago' : 'regalito'}\nTeléfono: ${H.esc(fila.telefono || 'sin teléfono')}\n`;
    if (extra.foto) texto += `\n📎 Captura de pago adjunta. Entró directo con su link, sin tu aprobación.\n`;
    if (extra.parecido) texto += `\n⚠️ <b>Ojo:</b> esta captura se parece mucho a otra ya usada (${H.esc(extra.parecido.nombre || 'otro cliente')}, ${H.esc(String(extra.parecido.createdAt || '').slice(0, 10))}). Revísala.\n`;
    texto += `\nLink de un solo uso. Si no lo ve en pantalla, mándaselo tú:\n${unico}`;
    const teclado = [];
    if (wa) teclado.push([{ text: '💬 Abrir su chat de WhatsApp', url: wa }]);
    teclado.push([{ text: '🔄 Link nuevo (si le sale expirado)', callback_data: `nl:${clave === 'stake' ? 's' : 'r'}:${fila.id}` }]);
    if (extra.foto) teclado.push([{ text: '🚫 Captura falsa: revocar su link', callback_data: `rv:${clave}:${fila.id}` }]);
    if (extra.foto) {
      const fd = new FormData();
      fd.append('chat_id', H.TG_ADMIN());
      fd.append('caption', texto.slice(0, 1020));
      fd.append('parse_mode', 'HTML');
      if (teclado.length) fd.append('reply_markup', JSON.stringify({ inline_keyboard: teclado }));
      fd.append('photo', new Blob([extra.foto], { type: 'image/jpeg' }), 'comprobante.jpg');
      const r = await fetch(`https://api.telegram.org/bot${H.TG_TOKEN()}/sendPhoto`, { method: 'POST', body: fd });
      const j = await r.json().catch(() => ({}));
      if (!j.ok) throw new Error('Telegram sendPhoto: ' + (j.description || r.status));
    } else {
      await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), parse_mode: 'HTML', disable_web_page_preview: true, text: texto, ...(teclado.length ? { reply_markup: { inline_keyboard: teclado } } : {}) });
    }
  } catch (e) { console.error('Aviso de link aprobado:', e.message); }
}

async function enviarFoto(chat_id, img, caption) {
  if (img.url) return H.tg('sendPhoto', { chat_id, photo: img.url, ...(caption ? { caption: aHtml(caption), parse_mode: 'HTML' } : {}) });
  const fd = new FormData();
  fd.append('chat_id', chat_id);
  if (caption) { fd.append('caption', aHtml(caption)); fd.append('parse_mode', 'HTML'); }
  fd.append('photo', new Blob([Buffer.from(img.base64, 'base64')], { type: img.mediaType || 'image/jpeg' }), 'foto.jpg');
  const r = await fetch(`https://api.telegram.org/bot${H.TG_TOKEN()}/sendPhoto`, { method: 'POST', body: fd });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error('Telegram sendPhoto: ' + (j.description || r.status));
  return j.result;
}

async function publicar({ clave, texto, imagenes, titulo }) {
  const c = await canalDe(clave);
  if (!c) throw new Error(`Falta el canal de ${clave}: crea el canal privado, agrega al bot como administrador y avísame.`);
  if (titulo) { // renombra el canal solo si cambió el nombre (ej. "STAKE DE PAGO 1 DE NOVIEMBRE DE 2026")
    const nuevo = String(titulo).slice(0, 128);
    if (nuevo !== c.titulo) {
      try { await H.tg('setChatTitle', { chat_id: c.chatId, title: nuevo }); await guardarCanal(clave, { id: c.chatId, title: nuevo }); }
      catch (e) { console.error('No pude renombrar el canal:', e.message); }
    }
  }
  const fotos = (imagenes || []).filter((i) => i && (i.base64 || i.url));
  const t = String(texto || '');
  const enviados = [];
  if (fotos.length === 1 && t.length <= 1000) enviados.push(await enviarFoto(c.chatId, fotos[0], t));
  else {
    for (const f of fotos) enviados.push(await enviarFoto(c.chatId, f, ''));
    if (t) enviados.push(await H.tg('sendMessage', { chat_id: c.chatId, text: aHtml(t), parse_mode: 'HTML' }));
  }
  for (const m of enviados) await anotarMsg(c.chatId, m.message_id);
  return { ok: true, enviados: enviados.length };
}

// Vacía el canal: PRIMERO borra todo el contenido y luego saca a los miembros anotados (ban + unban: pueden volver con un link nuevo).
async function vaciar({ clave, conservar }) {
  const c = await canalDe(clave);
  if (!c) throw new Error(`Falta el canal de ${clave}.`);
  const fijos = new Set((conservar || []).map(String));

  // 1) Contenido: manda un mensaje de prueba para saber cuál es el último código y borra de ESE hacia atrás (del más nuevo al más viejo)
  //    en tandas de 100. Telegram NO deja que un bot borre mensajes de más de 48 horas: como todo lo anterior a eso tampoco se puede borrar,
  //    cuando aparecen muchos seguidos que no se pueden se deja de buscar (así nunca se queda sin borrar lo reciente ni la prueba).
  let borrados = 0, noBorrados = 0, motivo = '', ultimo = 0, viejos = 0;
  const motivos = {};
  const anotar = (e) => { const m = String((e && e.message) || e).replace(/^Telegram[^:]*:\s*/i, '').slice(0, 140); motivos[m] = (motivos[m] || 0) + 1; if (!motivo) motivo = m; return m; };
  try {
    const sonda = await H.tg('sendMessage', { chat_id: c.chatId, text: '🧹', disable_notification: true });
    ultimo = sonda.message_id;
    let sinPermiso = false, rendido = false;
    for (let fin = ultimo; fin >= 1 && !rendido && !sinPermiso; fin -= 100) {
      const ini = Math.max(1, fin - 99);
      const ids = []; for (let i = fin; i >= ini; i--) ids.push(i);
      try { await H.tg('deleteMessages', { chat_id: c.chatId, message_ids: ids }); borrados += ids.length; }
      catch (e) {
        const m = anotar(e);
        if (/not enough rights|admin|forbidden|rights/i.test(m)) { noBorrados += fin; sinPermiso = true; break; } // sin permiso: no sigue intentando uno por uno
        let seguidos = 0;
        for (let k = 0; k < ids.length; k++) { // del más nuevo al más viejo
          try { await H.tg('deleteMessage', { chat_id: c.chatId, message_id: ids[k] }); borrados++; seguidos = 0; }
          catch (e2) {
            const m2 = anotar(e2); seguidos++;
            if (/can't be deleted|too old|older/i.test(m2)) viejos++; // más de 48 h (o ya no existe)
            if (seguidos >= 40) { rendido = true; break; } // lo que sigue hacia atrás es más viejo todavía
          }
        }
      }
      await pausa(150);
    }
    noBorrados = sinPermiso ? noBorrados : viejos;
  } catch (e) { throw new Error('No pude borrar el contenido: ' + e.message); }

  // 2) Miembros
  const miembros = (await H.leerHoja(HOJA_MIEMBROS)).filter((m) => String(m.chatId) === String(c.chatId));
  let sacados = 0, fallos = 0, conservados = 0;
  const quedan = [];
  for (const m of miembros) {
    if (fijos.has(String(m.userId))) { conservados++; quedan.push(m); continue; }
    try {
      await H.tg('banChatMember', { chat_id: c.chatId, user_id: Number(m.userId) });
      await H.tg('unbanChatMember', { chat_id: c.chatId, user_id: Number(m.userId), only_if_banned: true });
      sacados++;
    } catch (e) { fallos++; quedan.push(m); }
    await pausa(120);
  }
  await H.cambiarHoja(HOJA_MIEMBROS, (filas) => [...filas.filter((m) => String(m.chatId) !== String(c.chatId)), ...quedan]);
  await H.cambiarHoja(HOJA_MSGS, (filas) => filas.filter((f) => String(f.chatId) !== String(c.chatId)));
  return { ok: true, sacados, conservados, fallos, borrados, noBorrados, ultimo, motivo };
}

// Reporte al jefe por Telegram cuando termina de vaciar (corre en segundo plano para no cortarse por tiempo).
function reporteVaciar(clave, r) {
  const nom = clave === 'stake' ? 'stake de pago' : 'regalito';
  let t = `🧹 <b>Canal de ${nom} vaciado</b>\nMiembros sacados: ${r.sacados}${r.fallos ? ` (no pude sacar a ${r.fallos})` : ''}\n`;
  if (!r.noBorrados) t += `Contenido: borrado todo (mensajes 1 a ${r.ultimo}).`;
  else t += `✅ Lo reciente ya se borró.\n\n⏰ YA PASARON LAS 48 HORAS de ${r.noBorrados} mensajes: tienes que borrarlos manualmente (Telegram no deja que el bot los borre).\nAbre el canal, toca un mensaje, selecciona todos (en Telegram Web: clic en el primero y Mayús + clic en el último) y elimina.\n\nSi no se borra NI lo reciente, revisa que el bot sea administrador del canal con el permiso <b>"Eliminar mensajes"</b>. Motivo: ${H.esc(r.motivo || 'desconocido')}`;
  return t;
}

function montar(app, stakes, extra) {
  H = stakes;
  setTimeout(() => aplicarFotos().catch((e) => console.error('Fotos de canales:', e.message)), 45 * 1000);
  setInterval(() => aplicarFotos().catch((e) => console.error('Fotos de canales:', e.message)), 10 * 60 * 1000);
  const requireApiKey = (extra && extra.requireApiKey) || ((req, res) => res.status(500).json({ error: 'Sin clave configurada.' }));

  H.hooks.push(async (u) => {
    // El bot fue agregado como administrador de un canal -> lo guarda y avisa
    const mc = u.my_chat_member;
    if (mc && mc.chat && mc.chat.type === 'channel' && mc.new_chat_member && mc.new_chat_member.status === 'administrator') {
      const clave = claveDeTitulo(mc.chat.title);
      if (clave) {
        await guardarCanal(clave, mc.chat);
        await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: `✅ Canal de ${clave === 'stake' ? 'stake de pago' : 'regalito'} guardado: "${mc.chat.title}" (código ${mc.chat.id}).` }).catch(() => {});
      } else {
        await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: `Me agregaron como admin al canal "${mc.chat.title}" pero su nombre no dice "stake" ni "regalito". Escribe /canalstake o /canalregalito dentro del canal para guardarlo.` }).catch(() => {});
      }
    }
    // Mensajes del canal (los anota para poder borrarlos) y comandos de configuración
    const cp = u.channel_post;
    if (cp && cp.chat) {
      const c1 = CLAVES.find((k) => new RegExp('^/canal' + k + '(@\\w+)?$', 'i').test(String(cp.text || '').trim()));
      if (c1) {
        await guardarCanal(c1, cp.chat);
        await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: `✅ Canal de ${c1 === 'stake' ? 'stake de pago' : 'regalito'} guardado: "${cp.chat.title}".` }).catch(() => {});
        await H.tg('deleteMessage', { chat_id: cp.chat.id, message_id: cp.message_id }).catch(() => {});
        return;
      }
      const guardados = await H.leerHoja(HOJA_CANALES);
      if (guardados.some((f) => String(f.chatId) === String(cp.chat.id))) await anotarMsg(cp.chat.id, cp.message_id);
    }
    // Alguien entró o salió del canal
    const cm = u.chat_member;
    if (cm && cm.chat && cm.new_chat_member) {
      const guardados = await H.leerHoja(HOJA_CANALES);
      if (!guardados.some((f) => String(f.chatId) === String(cm.chat.id))) return;
      const us = cm.new_chat_member.user;
      if (['member', 'administrator'].includes(cm.new_chat_member.status) && !us.is_bot) {
        await H.cambiarHoja(HOJA_MIEMBROS, (filas) => filas.some((m) => String(m.chatId) === String(cm.chat.id) && String(m.userId) === String(us.id)) ? filas
          : [...filas, { chatId: String(cm.chat.id), userId: String(us.id), usuario: us.username || '', nombre: `${us.first_name || ''} ${us.last_name || ''}`.trim(), link: (cm.invite_link && cm.invite_link.name) || '', at: new Date().toISOString() }]);
      } else if (['left', 'kicked'].includes(cm.new_chat_member.status)) {
        await H.cambiarHoja(HOJA_MIEMBROS, (filas) => filas.filter((m) => !(String(m.chatId) === String(cm.chat.id) && String(m.userId) === String(us.id))));
      }
    }
  });

  app.get('/canal/estado', requireApiKey, async (req, res) => {
    try {
      const out = {};
      for (const k of CLAVES) {
        const c = await canalDe(k);
        out[k] = c ? { configurado: true, titulo: c.titulo, miembros: (await H.leerHoja(HOJA_MIEMBROS)).filter((m) => String(m.chatId) === String(c.chatId)).length } : { configurado: false };
      }
      res.json(out);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/canal/publicar', requireApiKey, async (req, res) => {
    try {
      const b = req.body || {};
      if (!CLAVES.includes(b.clave)) return res.status(400).json({ error: 'Canal inválido.' });
      res.json(await publicar({ clave: b.clave, texto: b.texto, imagenes: b.imagenes, titulo: b.titulo }));
    } catch (e) { console.error('Publicar en canal:', e); require('./alertas').avisar('pub-canal', `Falló una publicación en un canal de Telegram: ${e.message}`, { cooldownMin: 5 }).catch(() => {}); res.status(500).json({ error: e.message }); }
  });

  app.post('/canal/vaciar', requireApiKey, async (req, res) => {
    try {
      const b = req.body || {};
      if (!CLAVES.includes(b.clave)) return res.status(400).json({ error: 'Canal inválido.' });
      res.json({ ok: true, enSegundoPlano: true }); // responde ya; el resultado llega por Telegram al terminar
      vaciar({ clave: b.clave, conservar: b.conservar })
        .then((r) => H.tg('sendMessage', { chat_id: H.TG_ADMIN(), parse_mode: 'HTML', text: reporteVaciar(b.clave, r) }))
        .catch((e) => { console.error('Vaciar canal:', e); return H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: '⚠️ No pude vaciar el canal: ' + e.message }); })
        .catch(() => {});
    } catch (e) { console.error('Vaciar canal:', e); res.status(500).json({ error: e.message }); }
  });
}

// Solicitud de ingreso a uno de los canales (stake/regalito). Devuelve true si el canal es de los nuestros (ya se atendió).
// Entra solo si el link usado es el de un registro aprobado y nadie más lo ha usado; en cualquier otro caso pregunta al jefe.
async function manejarIngreso(jr) {
  const canales = await H.leerHoja(HOJA_CANALES);
  const canal = canales.find((f) => String(f.chatId) === String(jr.chat.id));
  if (!canal) return false;
  const url = (jr.invite_link && jr.invite_link.invite_link) || '';
  const hoja = canal.clave === 'regalito' ? 'RegistrosRegalito' : 'RegistrosStake';
  const reg = url ? (await H.leerHoja(hoja)).find((f) => f.estado === 'aprobado' && f.linkUnico === url) : null;
  const quien = `${jr.from.first_name || ''} ${jr.from.last_name || ''}`.trim() + (jr.from.username ? ` (@${jr.from.username})` : ' (sin usuario)');
  if (reg && (!reg.entroId || String(reg.entroId) === String(jr.from.id))) {
    await H.tg('approveChatJoinRequest', { chat_id: jr.chat.id, user_id: jr.from.id });
    if (!reg.entroId) await H.cambiarHoja(hoja, (filas) => filas.map((f) => String(f.id) === String(reg.id) ? { ...f, entroId: String(jr.from.id) } : f));
    return true;
  }
  const motivo = reg ? `Ese link ya lo usó otra persona (de ${reg.nombre || 'un cliente'}).` : 'Entró con un link que no corresponde a un registro aprobado.';
  await H.tg('sendMessage', {
    chat_id: H.TG_ADMIN(), parse_mode: 'HTML',
    text: `⚠️ <b>${H.esc(quien)}</b> pidió entrar a "${H.esc(jr.chat.title)}".\n${motivo}`,
    reply_markup: { inline_keyboard: [[{ text: '✅ Dejar entrar', callback_data: `jo:${jr.chat.id}:${jr.from.id}` }, { text: '❌ Rechazar', callback_data: `jn:${jr.chat.id}:${jr.from.id}` }]] }
  });
  return true;
}

module.exports = { montar, linkUnico, waLink, avisarLinkAprobado, canalDe, publicar, vaciar, manejarIngreso, aplicarFotos };
