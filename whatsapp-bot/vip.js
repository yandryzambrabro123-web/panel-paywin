// Registro público del grupo VIP (en TELEGRAM) + salida AUTOMÁTICA de los miembros vencidos.
//
// Todo pasa por Telegram: NO se manda nada a WhatsApp.
//
// Configuración (una sola vez): crea el grupo/canal VIP en Telegram, agrega al bot como
// ADMINISTRADOR (con permiso de invitar y de banear usuarios) y escribe  /vipgrupo  dentro del
// grupo. El bot guarda cuál es y desde ahí genera los links de ingreso solo.
//
// Entrada:
//   1. El cliente abre  <url del bot>/vip  (link único) y llena sus datos (la fecha de ingreso se
//      pone sola con el día de hoy).
//   2. Al jefe le llega un mensaje de Telegram con botones: Aprobar (mensual / trimestral / anual)
//      o Rechazar. El plan lo elige el jefe al aprobar.
//   3. Al aprobar: se crea un link de UN SOLO USO para esa persona, que se le muestra en pantalla
//      junto con un botón para activar los avisos de su membresía (abre el bot en Telegram). Queda
//      registrado en la hoja "VIPs" del panel (si ya existía esa cédula, se renueva).
//   4. Cuando la persona entra con su link, el bot anota su id de Telegram (así puede sacarla
//      después).
//
// Salida (automática, sin avisar al jefe por Telegram):
//   Todos los días desde las 9am (Ecuador), a cada miembro VIP con la membresía vencida el bot le
//   manda un mensaje por Telegram (si activó los avisos) y lo saca del grupo VIP. Solo queda una
//   anotación en la Bandeja del panel. Medidas de seguridad:
//     - Solo toca miembros creados DESPUÉS del corte del panel (los anteriores están "ocultos").
//     - Máximo MAX_POR_DIA personas por día.
//     - Al salir NO se borran sus datos: queda en el panel como inactivo (para remarketing) y marcado como ya sacado.
//     - Si el bot no es admin del grupo o no tiene el id de Telegram de la persona, no marca nada
//       y deja un aviso en la Bandeja.
//     - Interruptor de emergencia: variable de Railway VIP_AUTO_OFF=1 (apaga las salidas automáticas).

let H = null; // helpers de stakes.js (se asignan en montar)

const HOJA_VIPS = 'VIPs';
const HOJA_REGISTROS = 'RegistrosVip';
const HOJA_CONFIG = 'ConfigVip';
const CORTE_MS = 1792930800000; // mismo corte que el panel (PANEL_CORTE_MS en index.html)
const PLAN_MESES = { mensual: 1, trimestral: 3, anual: 12 };
// Mensaje de bienvenida que recibe por Telegram quien entra al grupo VIP (cámbialo aquí si quieres otro texto).
const MENSAJE_VIP = (nombre) => `Hola${nombre ? ' ' + nombre : ''} 👋 ¡Bienvenido al grupo VIP!\n\nDesde hoy recibes aquí nuestras apuestas. Te pedimos apostar siempre con responsabilidad y solo lo que puedas permitirte perder.\n\nCualquier duda, escríbenos${TELEFONO_AGENCIA ? ' al ' + TELEFONO_AGENCIA : ' por este chat'}.`;
// Número activo de la agencia: se cambia desde el panel (Win > Números) y se lee de la hoja WinNumeros cada 2 minutos.
// 13 dic 2026: el 0963966434 es el número PERSONAL de Yandry: nunca va en mensajes. Arranca vacío hasta leer el número en uso.
let TELEFONO_AGENCIA = '';
async function refrescarTelefonoAgencia() {
  try {
    const f = (await H.leerHoja('WinNumeros')).find((x) => String(x.estado) === 'activo');
    let n = f ? String(f.numero || '').replace(/\D/g, '').replace(/^593/, '0') : '';
    if (/^9\d{8}$/.test(n)) n = '0' + n; // la hoja se come el 0 inicial
    if (/^09\d{8}$/.test(n)) TELEFONO_AGENCIA = n;
  } catch (e) { /* se queda con el último */ }
}
const MAX_POR_DIA = 30;
const MAX_POR_CLICK = 40; // al usar el botón del panel
const fs = require('fs');
const path = require('path');
const HORA_SALIDA_MIN = 9 * 60; // 9:00 Ecuador

const idMs = (id) => { const n = parseInt(String(id || '').slice(0, -5), 36); return Number.isFinite(n) ? n : 0; };
const esVigente = (v) => idMs(v.id) >= CORTE_MS; // creado después del corte del panel
const removido = (v) => !!v.joinDate && String(v.removidoVip) === String(v.joinDate);

const permitidos = new Map(); // cédula -> hasta cuándo el jefe autorizó que se registre otra vez
const nombreNorm = (n, a) => `${n || ''} ${a || ''}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
// Fecha (dd/mm/aaaa) en que vence la membresía de ese VIP.
function venceEl(v) {
  const meses = PLAN_MESES[String(v.plan || 'mensual').toLowerCase()] || 1;
  const d = new Date(v.joinDate); if (isNaN(d)) return '';
  d.setMonth(d.getMonth() + meses);
  return d.toISOString().slice(0, 10).split('-').reverse().join('/');
}
const avisosActivo = new Map();
async function avisarActivo(v, intento, vence) {
  const ced = String(intento.cedula);
  if (Date.now() - (avisosActivo.get(ced) || 0) < 10 * 60 * 1000) return; // sin spam si insiste
  avisosActivo.set(ced, Date.now());
  const dias = diasRestantes(v, H.hoyEC());
  const wa = require('./canales').waLink(intento.telefono || v.contact);
  const texto = `🚫 <b>Intento de registro VIP con membresía ACTIVA</b>\n\nIntentó registrarse otra vez:\nNombre: <b>${H.esc(intento.nombre)} ${H.esc(intento.apellido)}</b>\nCédula: ${H.esc(intento.cedula)}\nTeléfono: ${H.esc(intento.telefono)}\n\nSu membresía actual: <b>${H.esc(v.name || '')}</b> — vence el <b>${H.esc(vence)}</b> (${dias} día${dias === 1 ? '' : 's'}).\n\nA la persona le dije que su membresía sigue activa y que podrá renovar cuando venza. Si quieres dejarlo registrarse igual, toca el botón (vale 6 horas).`;
  const filas = [[{ text: '✅ Dejarlo registrarse igual', callback_data: `vo:${ced}` }]];
  if (wa) filas.push([{ text: '💬 Abrir su chat de WhatsApp', url: wa }]);
  await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), parse_mode: 'HTML', text: texto, reply_markup: { inline_keyboard: filas } });
}

function diasRestantes(v, hoy) {
  if (!v.joinDate) return null;
  const meses = PLAN_MESES[String(v.plan || 'mensual').toLowerCase()] || 1;
  const d = new Date(v.joinDate);
  if (isNaN(d)) return null;
  d.setMonth(d.getMonth() + meses);
  return Math.ceil((new Date(d.toISOString().slice(0, 10)) - new Date(hoy)) / 86400000);
}
async function novedad(tipo, titulo, detalle) {
  return; // dic-2026: ya no hay grupo VIP. Nada de avisos del VIP por Telegram (solo lo importante llega).
  if (tipo !== 'alerta') return;
  try { await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: `⚠️ ${titulo}${detalle ? '\n' + detalle : ''}` }); }
  catch (e) { console.error('No se pudo avisar la alerta VIP:', e.message); }
}
const cambiarHojaSafe = (hoja, fn) => H.cambiarHoja(hoja, fn);

// ---------- Salida automática de vencidos ----------
// Borra TODO lo que hay de una persona: su fila de VIPs y sus registros.
async function borrarDatosVip(v) {
  const ced = String(v.cedula || '').replace(/\D/g, '');
  await cambiarHojaSafe(HOJA_VIPS, (filas) => filas.filter((f) => String(f.id) !== String(v.id)));
  await cambiarHojaSafe(HOJA_REGISTROS, (filas) => filas.filter((f) => String(f.id) !== String(v.registroId || '') && !(ced && String(f.cedula || '').replace(/\D/g, '') === ced)));
}

// Desactivación manual desde el panel (botón Eliminar): avisa por Telegram, saca del grupo y borra todo.
async function desactivarMiembro(id) {
  const v = (await H.leerHoja(HOJA_VIPS)).find((f) => String(f.id) === String(id));
  if (!v) return { ok: true, borrado: true, avisado: false, sacado: false, detalle: 'Ya no estaba en el sistema.' };
  const cfg = (await H.leerHoja(HOJA_CONFIG))[0];
  const tid = String(v.telegramId || '').replace(/\D/g, '');
  const out = { ok: true, avisado: false, sacado: false, borrado: false, detalle: '' };
  if (tid && cfg && cfg.chatId) {
    const primero = String(v.name || '').split(' ')[0] || '';
    const texto = `Hola ${primero} 👋\n\nTu membresía VIP ha sido desactivada y fuiste retirado del grupo.\n\nCualquier novedad, comunícate con atención al cliente: ${TELEFONO_AGENCIA}.`;
    try { await H.tg('sendMessage', { chat_id: tid, text: texto }); out.avisado = true; } catch (e) { out.detalle += 'No pude avisarle por Telegram (no activó los avisos). '; }
    try {
      await H.tg('banChatMember', { chat_id: cfg.chatId, user_id: Number(tid) });
      await H.tg('unbanChatMember', { chat_id: cfg.chatId, user_id: Number(tid), only_if_banned: true });
      out.sacado = true;
    } catch (e) { out.detalle += 'No pude sacarlo del grupo: ' + e.message.slice(0, 100) + '. Sácalo a mano. '; }
  } else {
    out.detalle += 'No tiene Telegram vinculado (no entró con su link), así que no pude avisarle ni sacarlo del grupo: sácalo a mano. ';
  }
  await borrarDatosVip(v);
  out.borrado = true;
  return out;
}

// Mensaje (con imagen 4x5) que recibe por Telegram quien ya no tiene membresía. Solo llega si la persona activó los avisos del bot.
const IMG_VENCIDO = path.join(__dirname, 'assets', 'vip-vencido.png');
const mensajeVencido = (v) => {
  const primero = String((v && v.name) || '').split(' ')[0] || '';
  return `Hola${primero ? ' ' + primero : ''} 👋✨\n\n⏰ Tu membresía VIP de PayWin llegó a su fin y te sacamos del grupo VIP 🔒\n\n🙏 Gracias por haber sido parte de la familia VIP. Estuvimos contigo en cada apuesta 🎯💚\n\n🔥 ¿Quieres seguir recibiendo nuestras apuestas y no perderte las próximas verdes? 🍀💰\n\n👉 Reactiva tu membresía escribiéndonos al ${TELEFONO_AGENCIA} 📲 y te dejamos listo en minutos ⚡\n\n¡Te esperamos de vuelta! 🏆🚀`;
};
// Devuelve true si el mensaje llegó. Si la persona nunca activó los avisos (o bloqueó al bot), lanza error.
async function avisarVencido(tid, v) {
  const texto = mensajeVencido(v);
  try {
    const fd = new FormData();
    fd.append('chat_id', String(tid)); fd.append('caption', texto.slice(0, 1020));
    fd.append('photo', new Blob([fs.readFileSync(IMG_VENCIDO)], { type: 'image/png' }), 'vip-vencido.png');
    const r = await fetch(`https://api.telegram.org/bot${H.TG_TOKEN()}/sendPhoto`, { method: 'POST', body: fd });
    const j = await r.json().catch(() => ({}));
    if (j.ok) return true;
    if (r.status === 403 || r.status === 400 && /chat not found/i.test(j.description || '')) throw new Error(j.description || 'Telegram no dejó escribirle.');
    console.error('VIP aviso con imagen:', j.description || r.status);
  } catch (e) { if (/Forbidden|chat not found|blocked/i.test(e.message)) throw e; console.error('VIP aviso con imagen:', e.message); }
  await H.tg('sendMessage', { chat_id: tid, text: texto }); // sin imagen, por si la foto falló
  return true;
}

let salidasHoy = { fecha: '', n: 0 };
let corriendo = false;
const intentosFallidos = new Map(); // id -> veces que falló (para no insistir toda la tarde)

const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Saca del grupo VIP de Telegram a quien ya no tiene membresía: le avisa por Telegram (con imagen), lo saca
// (ban + unban: puede volver si renueva) y lo deja marcado como ya sacado SIN borrar sus datos. manual=true: lo dispara el botón del panel
// (sin horario, también los desactivados a mano, reintenta todo y devuelve el reporte). manual=false: la revisión automática.
async function sacarVencidos({ manual = false } = {}) {
  const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const out = { sacados: [], avisados: 0, sinAviso: [], sinTelegram: [], fallos: [], pendientes: 0, sinGrupo: false, total: 0 };
  const vips = (await H.leerHoja(HOJA_VIPS)).filter((v) => esVigente(v) && !removido(v));
  const lista = vips.filter((v) => { const d = diasRestantes(v, hoy); return (d !== null && d < 0) || (manual && String(v.status || '') === 'inactive'); });
  out.total = lista.length;
  if (!lista.length) return out;
  const cfg = (await H.leerHoja(HOJA_CONFIG))[0];
  if (!cfg || !cfg.chatId) {
    out.sinGrupo = true;
    if (!manual && !intentosFallidos.get('cfg')) { intentosFallidos.set('cfg', 1); await novedad('alerta', 'No puedo sacar vencidos del VIP', 'Falta decirle al bot cuál es el grupo VIP: escribe /vipgrupo dentro del grupo de Telegram.'); }
    return out;
  }
  let hechos = 0;
  const tope = manual ? MAX_POR_CLICK : MAX_POR_DIA - salidasHoy.n;
  for (const v of lista) {
    const nombre = v.name || 'un miembro';
    const tid = String(v.telegramId || '').replace(/\D/g, '');
    if (!tid) {
      out.sinTelegram.push({ nombre, contacto: v.contact || '' });
      if (!manual && !intentosFallidos.get(v.id)) { intentosFallidos.set(v.id, 99); await novedad('alerta', `No pude sacar a ${nombre} del VIP`, 'Venció su membresía pero el bot no tiene su id de Telegram (no entró con su link). Sácalo a mano.'); }
      continue;
    }
    if (!manual && (intentosFallidos.get(v.id) || 0) >= 3) continue;
    if (hechos >= tope) { out.pendientes++; continue; }
    try {
      // 1) aviso por Telegram con imagen (una sola vez por vencimiento; solo llega si activó los avisos)
      if (String(v.avisoVip) !== String(v.joinDate)) {
        try { await avisarVencido(tid, v); out.avisados++; } catch (e) { out.sinAviso.push({ nombre, contacto: v.contact || '' }); console.error('No pude avisarle por Telegram a', nombre, e.message); }
        await cambiarHojaSafe(HOJA_VIPS, (filas) => filas.map((f) => String(f.id) === String(v.id) ? { ...f, avisoVip: String(f.joinDate) } : f));
      }
      // 2) sacarlo del grupo (ban + unban: queda fuera pero puede volver a entrar si renueva)
      await H.tg('banChatMember', { chat_id: cfg.chatId, user_id: Number(tid) });
      await H.tg('unbanChatMember', { chat_id: cfg.chatId, user_id: Number(tid), only_if_banned: true });
      // 3) NO se borran sus datos: queda guardado como inactivo (sirve para remarketing). Se marca como "ya sacado"
      //    (removidoVip = su fecha de ingreso) para no volver a sacarlo; si renueva, la fecha cambia y vuelve a seguirse.
      await cambiarHojaSafe(HOJA_VIPS, (filas) => filas.map((f) => String(f.id) === String(v.id) ? { ...f, removidoVip: String(f.joinDate) } : f));
      hechos++; salidasHoy.n++;
      out.sacados.push(nombre);
    } catch (e) {
      console.error('Error sacando vencido', nombre, e.message);
      out.fallos.push({ nombre, motivo: String(e.message || e).slice(0, 120) });
      const n = (intentosFallidos.get(v.id) || 0) + 1;
      intentosFallidos.set(v.id, n);
      if (!manual && n >= 3) await novedad('alerta', `No pude sacar a ${nombre} del VIP`, `Venció su membresía. Motivo: ${e.message}. Revisa que el bot sea admin con permiso de banear. Sácalo a mano.`);
    }
    await pausa(1200);
  }
  return out;
}

async function procesarVencidos() {
  if (corriendo || process.env.VIP_AUTO_OFF === '1') return;
  const ahora = new Date(Date.now() - 5 * 3600e3);
  const hoy = ahora.toISOString().slice(0, 10);
  const minutos = ahora.getUTCHours() * 60 + ahora.getUTCMinutes();
  if (minutos < HORA_SALIDA_MIN) return;
  if (!H.TG_TOKEN()) return;
  if (salidasHoy.fecha !== hoy) salidasHoy = { fecha: hoy, n: 0 };
  corriendo = true;
  try {
    const r = await sacarVencidos({ manual: false });
    for (const nombre of r.sacados) {
      const primero = String(nombre).split(' ')[0] || 'Un miembro';
      await novedad('vip', `${primero} salió del VIP por vencimiento`, 'Se le avisó por Telegram (si activó los avisos) y se le sacó del grupo. Sus datos siguen guardados como inactivo.');
    }
  } catch (e) {
    console.error('Revisión de vencidos VIP:', e.message);
  } finally { corriendo = false; }
}

// Reporte para el jefe (Telegram) cuando termina el botón "Sacar inactivos del grupo".
function textoReporte(r) {
  const wa = require('./canales').waLink;
  const linea = (x) => `• ${x.nombre}${x.contacto ? ' · ' + x.contacto : ''}${wa(x.contacto) ? '\n  💬 ' + wa(x.contacto) : ''}`;
  let t = `🧹 Sacar inactivos del VIP — listo\n(sus datos siguen guardados como inactivos)\n\n✅ Sacados del grupo: ${r.sacados.length}`;
  if (r.sacados.length) t += '\n' + r.sacados.slice(0, 30).map((n) => '• ' + n).join('\n');
  t += `\n📩 Les llegó el mensaje con imagen por Telegram: ${r.avisados}`;
  if (r.sinAviso.length) t += `\n\n🔕 Sacados, pero el mensaje NO les llegó (nunca abrieron el bot en Telegram). Escríbeles por WhatsApp:\n` + r.sinAviso.slice(0, 30).map(linea).join('\n');
  if (r.sinTelegram.length) t += `\n\n⚠️ NO pude sacarlos ni avisarles: el bot no sabe quiénes son en Telegram (no entraron con su link de registro). Sácalos a mano del grupo y escríbeles por WhatsApp:\n` + r.sinTelegram.slice(0, 30).map(linea).join('\n');
  if (r.fallos.length) t += `\n\n❌ Fallaron (${r.fallos.length}):\n` + r.fallos.slice(0, 15).map((x) => `• ${x.nombre}: ${x.motivo}`).join('\n') + '\nRevisa que el bot sea administrador del grupo con permiso de banear.';
  if (r.pendientes) t += `\n\n⏳ Quedaron ${r.pendientes} para la próxima: vuelve a tocar el botón.`;
  if (r.sinGrupo) t += '\n\n⚠️ Falta decirle al bot cuál es el grupo VIP: escribe /vipgrupo dentro del grupo de Telegram.';
  return t.slice(0, 3900);
}

// ---------- Mover a los ACTIVOS a un grupo VIP nuevo (Telegram) ----------
// Telegram no deja que un bot meta gente a un grupo: cada persona entra sola con su link personal (un solo uso, 7 días).
// Flujo: el jefe crea el grupo nuevo, agrega al bot como administrador y escribe /vipgrupo ahí. Luego, desde el panel,
// el bot le pone foto y descripción, y le manda a cada ACTIVO su link por DM (si abrió el bot). A los demás los deja en el
// reporte con un enlace de WhatsApp ya escrito. Al entrar con su link se guarda su id de Telegram (así después sí se puede sacar).
const DESC_GRUPO_VIP = '🏆 Grupo VIP PayWin\nAquí recibes las apuestas VIP del día 🎯\nApuesta con responsabilidad y solo lo que puedas permitirte perder ⚠️\nRenovaciones y dudas: atención al cliente de PayWin 💬';
const mensajeGrupoNuevo = (v, link) => {
  const primero = String((v && v.name) || '').split(' ')[0] || '';
  return `Hola${primero ? ' ' + primero : ''} 👋🔥\n\n🚨 ¡Estrenamos grupo VIP en Telegram! 🏆\n\n📲 Entra aquí con tu link personal 👇\n${link}\n\n🔐 El link es solo tuyo y sirve una vez, no lo compartas.\n⏳ Entra pronto: el grupo anterior se va a cerrar 🚪\n\n¡Nos vemos adentro! 🎯💰🍀`;
};
const esActivo = (v, hoy) => { const d = diasRestantes(v, hoy); return esVigente(v) && !removido(v) && d !== null && d >= 0 && String(v.status || 'active') !== 'inactive'; };

async function infoGrupoVip() {
  const cfg = (await H.leerHoja(HOJA_CONFIG))[0];
  if (!cfg || !cfg.chatId) throw new Error('Falta decirle al bot cuál es el grupo VIP: escribe /vipgrupo dentro del grupo nuevo de Telegram.');
  const chat = await H.tg('getChat', { chat_id: cfg.chatId });
  let miembros = null; try { miembros = await H.tg('getChatMemberCount', { chat_id: cfg.chatId }); } catch (e) { /* no crítico */ }
  const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const activos = (await H.leerHoja(HOJA_VIPS)).filter((v) => esActivo(v, hoy)).length;
  return { titulo: chat.title || '', miembros, activos };
}

async function prepararGrupoVip(chatId) {
  const out = { foto: false, descripcion: false };
  try { await H.tg('setChatDescription', { chat_id: chatId, description: DESC_GRUPO_VIP.slice(0, 255) }); out.descripcion = true; } catch (e) { console.error('Descripción del grupo VIP:', e.message); }
  try {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('photo', new Blob([fs.readFileSync(path.join(__dirname, 'assets', 'vip-grupo.jpg'))], { type: 'image/jpeg' }), 'vip-grupo.jpg');
    const r = await fetch(`https://api.telegram.org/bot${H.TG_TOKEN()}/setChatPhoto`, { method: 'POST', body: fd });
    const j = await r.json().catch(() => ({}));
    out.foto = !!j.ok; if (!j.ok) console.error('Foto del grupo VIP:', j.description || r.status);
  } catch (e) { console.error('Foto del grupo VIP:', e.message); }
  return out;
}

async function moverActivos() {
  const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const out = { enviados: [], porWhatsapp: [], fallos: [], total: 0, prep: null };
  const cfg = (await H.leerHoja(HOJA_CONFIG))[0];
  if (!cfg || !cfg.chatId) throw new Error('Falta decirle al bot cuál es el grupo VIP: escribe /vipgrupo dentro del grupo nuevo.');
  out.prep = await prepararGrupoVip(cfg.chatId);
  const wa = require('./canales').waLink;
  const lista = (await H.leerHoja(HOJA_VIPS)).filter((v) => esActivo(v, hoy));
  out.total = lista.length;
  for (const v of lista) {
    const nombre = v.name || 'Sin nombre';
    let link = '';
    try {
      link = (await H.tg('createChatInviteLink', { chat_id: cfg.chatId, member_limit: 1, expire_date: Math.floor(Date.now() / 1000) + 7 * 86400, name: 'vip:' + (v.registroId || v.id) })).invite_link;
    } catch (e) { out.fallos.push({ nombre, motivo: 'No pude crear su link: ' + String(e.message).slice(0, 80) }); await pausa(500); continue; }
    const tid = String(v.telegramId || '').replace(/\D/g, '');
    let llego = false;
    if (tid) { try { await H.tg('sendMessage', { chat_id: Number(tid), disable_web_page_preview: true, text: mensajeGrupoNuevo(v, link) }); llego = true; } catch (e) { /* no abrió el bot */ } }
    if (llego) out.enviados.push(nombre);
    else {
      const base = wa(v.contact);
      out.porWhatsapp.push({ nombre, contacto: v.contact || '', wa: base ? base + '?text=' + encodeURIComponent(`Hola ${String(v.name || '').split(' ')[0]} 👋 Este es tu link personal para el nuevo grupo VIP de PayWin 🏆 (sirve una sola vez): ${link}`) : '', link });
    }
    await pausa(700);
  }
  return out;
}

function textoReporteMover(r) {
  let t = `🚀 Grupo VIP nuevo — listo\n\n📸 Foto del grupo: ${r.prep && r.prep.foto ? '✅' : '⚠️ no pude (¿el bot es admin con permiso de cambiar info?)'}\n📝 Descripción: ${r.prep && r.prep.descripcion ? '✅' : '⚠️ no pude'}\n\n📩 Link enviado por Telegram: ${r.enviados.length} de ${r.total}`;
  if (r.enviados.length) t += '\n' + r.enviados.slice(0, 30).map((n) => '• ' + n).join('\n');
  if (r.porWhatsapp.length) t += `\n\n💬 Estos nunca abrieron el bot, así que no pude escribirles. Toca el enlace y se abre su WhatsApp con el mensaje ya escrito:\n` + r.porWhatsapp.slice(0, 30).map((x) => `• ${x.nombre}${x.contacto ? ' · ' + x.contacto : ''}\n  ${x.wa || x.link}`).join('\n');
  if (r.fallos.length) t += `\n\n❌ Fallaron:\n` + r.fallos.slice(0, 15).map((x) => `• ${x.nombre}: ${x.motivo}`).join('\n');
  t += '\n\nLos links sirven una sola vez y vencen en 7 días. Cuando todos hayan entrado, deja tu mensaje en el grupo viejo y ciérralo.';
  return t;
}
// Telegram acepta máximo 4096 caracteres por mensaje: se parte el reporte por bloques.
function enTrozos(t, max = 3800) {
  const out = []; let cur = '';
  for (const b of String(t).split('\n\n')) {
    if ((cur + '\n\n' + b).length > max && cur) { out.push(cur); cur = b; } else cur = cur ? cur + '\n\n' + b : b;
  }
  if (cur) out.push(cur);
  return out.flatMap((x) => x.length > 4000 ? x.match(/[\s\S]{1,3900}/g) : [x]);
}

// ---------- Registro público ----------

const EJEMPLO = require('./ejemplo-captura');
const AYUDA_TG = require('./ayuda-telegram');
const PAGINA = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Registro VIP</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:#0b0d12;color:#f3ead6;font-family:Inter,system-ui,sans-serif;display:flex;justify-content:center;padding:20px}
.w{width:100%;max-width:440px}h1{font-size:22px;margin:18px 0 4px}p{color:#9aa3b2;font-size:14px;line-height:1.45}
.c{background:linear-gradient(180deg,#161a23,#10131a);border:1px solid rgba(212,175,106,.3);border-radius:16px;padding:20px;margin-top:16px}
label{display:block;font-size:12.5px;color:#9aa3b2;margin:14px 0 6px}input{width:100%;padding:13px;border-radius:10px;border:1px solid #2a3040;background:#0b0d12;color:#fff;font-size:16px}
input:focus{outline:2px solid #D4AF6A;border-color:transparent}input[disabled]{opacity:.7}button,a.b{display:block;width:100%;margin-top:20px;padding:14px;border:0;border-radius:12px;background:linear-gradient(180deg,#e6c47e,#c79d4f);color:#1a1405;font-weight:700;font-size:16px;text-align:center;text-decoration:none;cursor:pointer}
button:disabled{opacity:.5}.n{font-size:12.5px;color:#D4AF6A;margin-top:6px;min-height:16px}.e{color:#ff7a7a;font-size:13.5px;margin-top:12px}
${EJEMPLO.CSS}${AYUDA_TG.CSS}</style></head><body><div class="w"><h1>Registro VIP</h1><p>Completa tus datos para que aprobemos tu ingreso al grupo VIP.</p><div class="c" id="box"></div>${AYUDA_TG.HTML}</div>
<script>
const EJ=${JSON.stringify(EJEMPLO.chat('vip'))};
const $=s=>document.querySelector(s);let timer=null;const box=$('#box');const TIPTG=${JSON.stringify(AYUDA_TG.TIP_APROBADO)};
function esc(s){return String(s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}
function hoy(){const d=new Date(Date.now()-5*3600e3);return d.toISOString().slice(0,10)}
let regId='';
function form(d,aviso){
  d=d||{};
  box.innerHTML='<label>Nombre</label><input id="nom" autocomplete="given-name"><label>Apellido</label><input id="ape" autocomplete="family-name">'+
  '<label>Número de cédula</label><input id="ced" inputmode="numeric" maxlength="10" placeholder="1700000000" autocomplete="off">'+
  '<label>Ciudad</label><input id="ciu" autocomplete="address-level2"><label>Correo electrónico</label><input id="cor" type="email" inputmode="email" autocapitalize="none" autocomplete="email">'+
  '<label>Número de teléfono</label><input id="tel" inputmode="tel" maxlength="10" placeholder="0999999999"><label>Fecha de ingreso</label><input id="fec" disabled value="'+hoy()+'">'+
  (regId?'':'<div style="border:2px solid #D4AF6A;border-radius:12px;padding:14px;margin-top:16px;background:rgba(212,175,106,.08)"><div style="font-size:15px;font-weight:800;color:#f2d27a;margin-bottom:6px">📎 Carga aquí el comprobante de tu transferencia <span style="color:#ff7a7a">(OBLIGATORIO)</span></div><div style="font-size:13.5px;line-height:1.45;color:#f3ead6;margin-bottom:10px">Sube la captura del <b>comprobante de la transferencia de $50</b> (membresía mensual). Debe verse la <b>fecha de hoy</b> y el <b>monto</b>. Sin esta captura no puedes continuar.</div>'+EJ+'<input id="cmp" type="file" accept="image/*"><div style="font-size:12.5px;color:#9aa3b2;margin-top:8px">Cada captura se puede usar una sola vez.</div></div>')+
  '<div class="e" id="err"></div><button id="env">Enviar registro</button>';
  $('#ced').oninput=e=>{e.target.value=e.target.value.replace(/\\D/g,'')};
  $('#env').onclick=enviar;
  const ids={nom:'nombre',ape:'apellido',ced:'cedula',ciu:'ciudad',cor:'correo',tel:'telefono'};
  Object.keys(ids).forEach(k=>{if(d[ids[k]])$('#'+k).value=d[ids[k]]});
  if(aviso)box.insertAdjacentHTML('afterbegin','<p style="color:#D4AF6A;font-size:14.5px;margin:0 0 6px">'+esc(aviso)+'</p>');
}
async function enviar(){
  const b=$('#env'),er=$('#err');er.textContent='';
  const body={cedula:$('#ced').value,nombre:$('#nom').value,apellido:$('#ape').value,ciudad:$('#ciu').value,correo:$('#cor').value,telefono:$('#tel').value,registroId:regId};
  if(!body.nombre.trim()||!body.apellido.trim()||body.cedula.replace(/\\D/g,'').length!==10||!body.ciudad.trim()||!body.correo.includes('@')||body.telefono.replace(/\\D/g,'').length<9){er.textContent='Completa todos los campos.';return}
  const fl=$('#cmp')?$('#cmp').files[0]:null;
  if(!regId&&!fl){er.textContent='El comprobante de tu transferencia es obligatorio: sin él no puedes continuar.';return}
  b.disabled=true;b.textContent=fl?'Verificando tu captura…':'Enviando…';
  try{if(fl)body.comprobante=await leerImg(fl);const r=await fetch('/vip/registro',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();
    if(!r.ok)throw new Error(d.error||'Error');if(d.yaActivo){box.innerHTML='<p style="color:#D4AF6A;font-size:17px">⚠️ Tu membresía VIP sigue activa.</p><p>Vence el '+esc(d.hasta||'')+'. Podrás renovarla cuando venza. Si crees que es un error, escríbenos por WhatsApp.</p>';return}espera(d.id)}catch(e){er.textContent=e.message;b.disabled=false;b.textContent='Enviar registro'}
}
function leerImg(f){return new Promise((ok,no)=>{const u=URL.createObjectURL(f),im=new Image();im.onload=()=>{const m=1400,k=Math.min(1,m/Math.max(im.width,im.height)),c=document.createElement('canvas');c.width=Math.round(im.width*k);c.height=Math.round(im.height*k);c.getContext('2d').drawImage(im,0,0,c.width,c.height);URL.revokeObjectURL(u);ok(c.toDataURL('image/jpeg',0.85))};im.onerror=()=>no(new Error('No pude leer esa imagen.'));im.src=u})}
function espera(id){
  box.innerHTML='<p style="color:#f3ead6;font-size:16px">⏳ Registro enviado. Estamos revisando tu pago; no cierres esta pantalla.</p>';
  const tick=async()=>{try{const r=await fetch('/vip/estado/'+id);const d=await r.json();
    if(d.estado==='aprobado'){clearInterval(timer);box.innerHTML='<p style="color:#7ee2a8;font-size:17px">✅ ¡Aprobado! Bienvenido al VIP.</p><p>1. Entra al grupo con tu link personal (sirve una sola vez, no lo compartas).</p><a class="b" href="'+esc(d.link)+'" target="_blank" rel="noopener">Entrar al grupo VIP</a>'+TIPTG+(d.bot?'<p style="margin-top:18px">2. Activa los avisos de tu membresía (te avisamos antes de que termine).</p><a class="b" style="background:#232a38;color:#f3ead6;margin-top:8px" href="https://t.me/'+esc(d.bot)+'?start=vip_'+esc(id)+'" target="_blank" rel="noopener">Activar avisos</a>':'')}
    else if(d.estado==='corregir'){clearInterval(timer);regId=id;form(d.datos,'Falta o está mal algún dato. Revísalo y vuelve a enviar.')}
    else if(d.estado==='rechazado'){clearInterval(timer);box.innerHTML='<p style="color:#ff7a7a;font-size:16px">No pudimos aprobar tu registro. Comunícate con la agencia.</p>'}
  }catch(e){}};
  timer=setInterval(tick,4000);
}
form();
</script></body></html>`;

let botUsername = '';
async function nombreBot() {
  if (botUsername) return botUsername;
  try { const me = await H.tg('getMe', {}); botUsername = me.username || ''; } catch (e) { /* sin nombre: la página no muestra el botón de avisos */ }
  return botUsername;
}

// Guarda el id de Telegram de la persona (en su registro y en su fila de VIPs) para poder sacarla y avisarle después.
// Bienvenida por Telegram: una sola vez por registro. Solo le llega si la persona ya activó los avisos
// (Telegram no deja que un bot le escriba primero a nadie); si todavía no, se manda cuando los active.
async function enviarBienvenida(regId, userId) {
  if (!regId || !userId) return;
  let reg = null;
  try { reg = (await H.leerHoja(HOJA_REGISTROS)).find((f) => String(f.id) === String(regId)); } catch (e) { return; }
  if (!reg || reg.bienvenida === 'si' || reg.estado !== 'aprobado') return;
  try {
    await H.tg('sendMessage', { chat_id: userId, text: MENSAJE_VIP(reg.nombre) });
    await H.cambiarHoja(HOJA_REGISTROS, (filas) => filas.map((f) => String(f.id) === String(regId) ? { ...f, bienvenida: 'si' } : f));
  } catch (e) { /* todavía no activó los avisos: se manda cuando lo haga */ }
}

async function vincularTelegram(regId, userId) {
  if (!regId || !userId) return;
  await H.cambiarHoja(HOJA_REGISTROS, (filas) => filas.map((f) => String(f.id) === String(regId) ? { ...f, telegramId: String(userId) } : f));
  await H.cambiarHoja(HOJA_VIPS, (filas) => filas.map((f) => String(f.registroId || '') === String(regId) ? { ...f, telegramId: String(userId) } : f));
}

// ---- Envío al grupo VIP de TELEGRAM (reemplaza al grupo VIP de WhatsApp) ----
// Todo lo que antes iba al grupo VIP de WhatsApp (buenos días, apuestas, ganadas) sale por aquí.
const VIP_WHATSAPP_JID = '120363411532196622@g.us'; // solo el grupo "VIP" (no "VIP Más Parley")
// Convierte el formato de WhatsApp (*negrita*) a HTML de Telegram y escapa lo demás
function aHtmlTelegram(t) {
  return String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\*([^*\n]+)\*/g, '<b>$1</b>');
}
// Sticker separador (el mismo logo PayWin que usan los grupos de WhatsApp): se manda después de cada publicación del VIP para
// que se vea dónde termina una y empieza otra. Mejor esfuerzo: si falla no tumba el envío.
const _sepFileIds = {};
async function mandarSeparadorVip(chat_id, tipo) {
  const clave = ['vip', 'gratis', 'live', 'ganada', 'stake', 'regalito'].includes(String(tipo)) ? String(tipo) : 'general';
  try {
    if (_sepFileIds[clave]) { await H.tg('sendSticker', { chat_id, sticker: _sepFileIds[clave] }); return; }
    const fs = require('fs'), path = require('path');
    let archivo = path.join(__dirname, 'assets', clave === 'general' ? 'separador.webp' : `separador-${clave}.webp`);
    if (!fs.existsSync(archivo)) archivo = path.join(__dirname, 'assets', 'separador.webp');
    const buf = fs.readFileSync(archivo);
    const fd = new FormData();
    fd.append('chat_id', chat_id);
    fd.append('sticker', new Blob([buf], { type: 'image/webp' }), 'separador.webp');
    const r = await fetch(`https://api.telegram.org/bot${H.TG_TOKEN()}/sendSticker`, { method: 'POST', body: fd });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(j.description || r.status);
    _sepFileIds[clave] = (j.result && j.result.sticker && j.result.sticker.file_id) || '';
  } catch (e) {
    console.error('No se pudo mandar el separador al VIP de Telegram:', e && e.message);
    try { await H.tg('sendMessage', { chat_id, text: '━━━━━━━━━━━━━━━━━━━━' }); } catch (e2) { /* nada */ }
  }
}
async function enviarAlGrupoVip({ texto, imagenes, sinSeparador, tipo }) {
  const cfg = (await H.leerHoja(HOJA_CONFIG))[0];
  if (!cfg || !cfg.chatId) throw new Error('Falta el grupo VIP de Telegram: escribe /vipgrupo dentro del grupo.');
  const chat_id = cfg.chatId;
  const fotos = (imagenes || []).filter((i) => i && (i.base64 || i.url));
  const token = H.TG_TOKEN();
  const subir = async (img, caption) => {
    if (img.url) return H.tg('sendPhoto', { chat_id, photo: img.url, ...(caption ? { caption: aHtmlTelegram(caption), parse_mode: 'HTML' } : {}) });
    const fd = new FormData();
    fd.append('chat_id', chat_id);
    if (caption) { fd.append('caption', aHtmlTelegram(caption)); fd.append('parse_mode', 'HTML'); }
    fd.append('photo', new Blob([Buffer.from(img.base64, 'base64')], { type: img.mediaType || 'image/jpeg' }), 'foto.jpg');
    const r = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: 'POST', body: fd });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error('Telegram sendPhoto: ' + (j.description || r.status));
    return j.result;
  };
  const t = await require('./numero').alVigente(String(texto || '')); // seguro del número: nunca sale uno bloqueado
  if (fotos.length === 1 && t.length <= 1000) { await subir(fotos[0], t); if (!sinSeparador) await mandarSeparadorVip(chat_id, tipo); return; }
  for (const f of fotos) await subir(f, '');
  if (t) await H.tg('sendMessage', { chat_id, text: aHtmlTelegram(t), parse_mode: 'HTML' });
  if (!sinSeparador) await mandarSeparadorVip(chat_id, tipo);
}


// ---------- Auditoría del grupo VIP (comando /vipauditoria en el chat del bot) ----------
// Compara a los miembros registrados en el sistema contra el grupo VIP de Telegram. Primero MUESTRA el resultado y solo
// escribe a la gente cuando tú aprietas el botón. Límites de Telegram: el bot solo puede escribirle a quien ya activó el
// bot, y NO puede listar quién está dentro de un grupo (solo consultar a una persona por su id).
const URL_PUBLICA = () => String(process.env.PUBLIC_URL || 'https://panel-paywin-production.up.railway.app').replace(/\/$/, '');
async function auditarVip() {
  const cfg = (await H.leerHoja(HOJA_CONFIG))[0];
  if (!cfg || !cfg.chatId) throw new Error('Falta configurar el grupo VIP (/vipgrupo).');
  const vips = (await H.leerHoja(HOJA_VIPS)).filter((v) => esVigente(v) && !removido(v) && String(v.status || 'active') !== 'inactive');
  const r = { dentro: 0, faltan: [], sinTelegram: [], noVerificados: [], total: vips.length, chatId: cfg.chatId };
  for (const v of vips) {
    const tid = String(v.telegramId || '').replace(/\D/g, '');
    if (!tid) { r.sinTelegram.push(v); continue; }
    try {
      const m = await H.tg('getChatMember', { chat_id: cfg.chatId, user_id: Number(tid) });
      if (['member', 'administrator', 'creator'].includes(m.status) || (m.status === 'restricted' && m.is_member)) r.dentro++;
      else r.faltan.push({ v, tid });
    } catch (e) { r.noVerificados.push(v); }
    await new Promise((ok) => setTimeout(ok, 80));
  }
  return r;
}
const nombreV = (v) => String(v.name || 'Sin nombre');
async function enviarAvisosFaltantes() {
  const r = await auditarVip();
  let enviados = 0; const fallidos = [];
  for (const { v, tid } of r.faltan) {
    try {
      const link = (await H.tg('createChatInviteLink', { chat_id: r.chatId, member_limit: 1, expire_date: Math.floor(Date.now() / 1000) + 72 * 3600, name: 'vip:' + (v.registroId || v.id) })).invite_link;
      const primero = nombreV(v).split(' ')[0];
      await H.tg('sendMessage', { chat_id: Number(tid), disable_web_page_preview: true, text: `Hola ${primero} 👋\n\nTe escribo de parte de PayWin: el jefe me pidió avisarte que ya estás registrado en el sistema, pero todavía no te has unido al grupo VIP.\n\nEntra con este enlace directo (es personal, sirve una sola vez):\n${link}\n\nCualquier duda, escríbenos al ${TELEFONO_AGENCIA}.` });
      enviados++;
    } catch (e) { fallidos.push(nombreV(v)); }
    await new Promise((ok) => setTimeout(ok, 300));
  }
  return { enviados, fallidos, total: r.faltan.length };
}

function montar(app, stakes, extra) {
  H = stakes;
  refrescarTelefonoAgencia(); setInterval(refrescarTelefonoAgencia, 20 * 1000);
  const requireApiKey = (extra && extra.requireApiKey) || ((req, res) => res.status(500).json({ error: 'Sin clave configurada.' }));

  // El panel (a través de Vercel) llama a este endpoint con la clave del bot.
  app.post('/vip/desactivar', requireApiKey, async (req, res) => {
    try {
      const id = String((req.body || {}).id || '');
      if (!id) return res.status(400).json({ error: 'Falta el id.' });
      res.json(await desactivarMiembro(id));
    } catch (e) {
      console.error('Desactivar VIP:', e);
      res.status(500).json({ error: 'No se pudo desactivar: ' + e.message });
    }
  });


  // Botón del panel "Sacar inactivos del grupo": corre en segundo plano y manda el reporte al Telegram del jefe.
  app.post('/vip/sacar-inactivos', requireApiKey, async (req, res) => {
    if (corriendo) return res.status(409).json({ error: 'Ya se está sacando a alguien ahora mismo. Espera el reporte por Telegram.' });
    if (!H.TG_TOKEN()) return res.status(400).json({ error: 'Falta TELEGRAM_BOT_TOKEN en el bot.' });
    corriendo = true;
    res.json({ ok: true, enSegundoPlano: true });
    try {
      const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
      if (salidasHoy.fecha !== hoy) salidasHoy = { fecha: hoy, n: 0 };
      const r = await sacarVencidos({ manual: true });
      await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: r.total ? textoReporte(r) : '🧹 No hay inactivos para sacar: todos están al día ✅' }).catch((e) => console.error('Reporte sacar inactivos:', e.message));
    } catch (e) {
      console.error('Sacar inactivos:', e);
      await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: '❌ No pude sacar a los inactivos: ' + e.message }).catch(() => {});
    } finally { corriendo = false; }
  });

  // Panel: ¿cuál es el grupo VIP que tiene el bot ahora? (para confirmar que ya es el NUEVO antes de mandar links)
  app.get('/vip/grupo-info', requireApiKey, async (req, res) => {
    try { res.json({ ok: true, ...(await infoGrupoVip()) }); }
    catch (e) { res.status(400).json({ error: e.message }); }
  });
  // Panel: "Mover activos al grupo nuevo". En segundo plano; el reporte llega por Telegram.
  let moviendo = false;
  app.post('/vip/mover-activos', requireApiKey, async (req, res) => {
    if (moviendo) return res.status(409).json({ error: 'Ya se está haciendo. Espera el reporte por Telegram.' });
    if (!H.TG_TOKEN()) return res.status(400).json({ error: 'Falta TELEGRAM_BOT_TOKEN en el bot.' });
    moviendo = true;
    res.json({ ok: true, enSegundoPlano: true });
    try {
      const r = await moverActivos();
      for (const parte of enTrozos(textoReporteMover(r))) await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), disable_web_page_preview: true, text: parte }).catch((e) => console.error('Reporte mover activos:', e.message));
    } catch (e) {
      console.error('Mover activos:', e);
      await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: '❌ No pude mover a los activos: ' + e.message }).catch(() => {});
    } finally { moviendo = false; }
  });

  // Escucha de Telegram: /vipgrupo, /start vip_<id> y entradas al grupo con un link personal
  H.hooks.push(async (u) => {
    // Solicitud de ingreso al grupo VIP con un link que mandó el bot: te pregunta para aprobar
    const jr = u.chat_join_request;
    if (jr && jr.invite_link && /^vip:/.test(jr.invite_link.name || '')) {
      const cfgJ = (await H.leerHoja(HOJA_CONFIG))[0];
      if (cfgJ && String(cfgJ.chatId) === String(jr.chat.id)) {
        u.__atendido = true;
        const quien = `${jr.from.first_name || ''} ${jr.from.last_name || ''}`.trim() + (jr.from.username ? ` (@${jr.from.username})` : '');
        await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), parse_mode: 'HTML', text: `✅ <b>${H.esc(quien)}</b> está registrado en el sistema y pidió entrar al grupo VIP con el enlace que le mandaste.`, reply_markup: { inline_keyboard: [[{ text: '✅ Dejar entrar', callback_data: `jo:${jr.chat.id}:${jr.from.id}` }, { text: '❌ Rechazar', callback_data: `jn:${jr.chat.id}:${jr.from.id}` }]] } }).catch(() => {});
        return;
      }
    }
    const mAud = u.message;
    if (mAud && typeof mAud.text === 'string' && /^\/vipauditoria(@\w+)?$/i.test(mAud.text.trim()) && mAud.chat.type === 'private' && String(mAud.from && mAud.from.id) === H.TG_ADMIN()) {
      await H.tg('sendMessage', { chat_id: mAud.chat.id, text: '🔎 Revisando a los miembros VIP registrados contra el grupo... (puede tardar un poco)' }).catch(() => {});
      try {
        const r = await auditarVip();
        const lista = (arr, f) => arr.slice(0, 25).map((x) => '• ' + f(x)).join('\n') + (arr.length > 25 ? `\n… y ${arr.length - 25} más` : '');
        let t = `📋 <b>Auditoría del grupo VIP</b>\nRegistrados en el sistema: ${r.total}\n\n✅ Registrados y dentro del grupo: ${r.dentro}\n`;
        t += `⚠️ Registrados que NO están en el grupo: ${r.faltan.length}\n${r.faltan.length ? H.esc(lista(r.faltan, (x) => nombreV(x.v))) + '\n' : ''}`;
        t += `\n❓ Registrados sin Telegram vinculado (no puedo verificarlos ni escribirles): ${r.sinTelegram.length}\n${r.sinTelegram.length ? H.esc(lista(r.sinTelegram, (v) => nombreV(v) + (v.contact ? ' · ' + v.contact : ''))) + '\n' : ''}`;
        if (r.noVerificados.length) t += `\n⚠️ No pude consultar a ${r.noVerificados.length} (revisa que el bot sea admin del grupo VIP).\n`;
        t += `\nOjo: Telegram no deja al bot ver la lista de miembros del grupo, así que a los que están dentro y NO registrados solo puedo avisarles con un mensaje en el grupo.`;
        const botones = [];
        if (r.faltan.length) botones.push([{ text: `✉️ Escribirle a los ${r.faltan.length} que faltan (con link)`, callback_data: 'va:s' }]);
        botones.push([{ text: '📣 Publicar en el grupo el link de registro', callback_data: 'vb:s' }]);
        await H.tg('sendMessage', { chat_id: mAud.chat.id, parse_mode: 'HTML', text: t, reply_markup: { inline_keyboard: botones } });
      } catch (e) { await H.tg('sendMessage', { chat_id: mAud.chat.id, text: '⚠️ ' + e.message }).catch(() => {}); }
      return;
    }
    const m = u.message || u.channel_post;
    if (m && typeof m.text === 'string') {
      const t = m.text.trim();
      const esAdmin = !m.from || String(m.from.id) === H.TG_ADMIN();
      if (/^\/vipgrupo(@\w+)?$/i.test(t) && m.chat.type !== 'private' && esAdmin) {
        await H.cambiarHoja(HOJA_CONFIG, () => [{ chatId: String(m.chat.id), titulo: m.chat.title || '', actualizado: new Date().toISOString() }]);
        await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: `✅ Grupo VIP guardado: "${m.chat.title || m.chat.id}". Desde ahora los clientes aprobados reciben un link de ingreso a este grupo.` }).catch(() => {});
        return;
      }
      const st = t.match(/^\/start\s+vip_(\w+)$/i);
      if (st && m.chat.type === 'private' && m.from) {
        await vincularTelegram(st[1], m.from.id);
        await H.tg('sendMessage', { chat_id: m.chat.id, text: '✅ Listo. Aquí te voy a avisar cuando tu membresía VIP esté por terminar.' }).catch(() => {});
        await enviarBienvenida(st[1], m.from.id);
        return;
      }
    }
    const cm = u.chat_member;
    if (cm && cm.invite_link && /^vip:/.test(cm.invite_link.name || '') && ['member', 'administrator'].includes(cm.new_chat_member && cm.new_chat_member.status)) {
      await vincularTelegram(cm.invite_link.name.slice(4), cm.new_chat_member.user.id);
      await enviarBienvenida(cm.invite_link.name.slice(4), cm.new_chat_member.user.id);
    }
  });

  // Botones de Telegram:  vp:<id>:<m|t|a> = aprobar con ese plan   vr:<id> = rechazar
  const PLANES = { m: 'mensual', t: 'trimestral', a: 'anual' };
  const marcar = async (cq, txt) => {
    await H.tg('answerCallbackQuery', { callback_query_id: cq.id, text: txt }).catch(() => {});
    if (cq.message) await H.tg('editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [[{ text: txt, callback_data: 'x' }]] } }).catch(() => {});
  };
  H.manejadores.vp = async (cq, [id, p]) => {
    const rec = await H.recuperarRegistro(HOJA_REGISTROS, id, cq, 'vip');
    const r = await aprobar(id, PLANES[p] || 'mensual', rec);
    if (r.ok && r.link) await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: `✅ Aprobado: ${r.nombre || ''}\nTeléfono: ${r.telefono || ''}\nLink de un solo uso al grupo VIP (si la persona no ve su link en pantalla, mándaselo tú):\n${r.link}` }).catch(() => {});
    await marcar(cq, r.error ? `⚠️ ${r.error}` : `✅ Aprobado (${PLANES[p] || 'mensual'})`);
    if (r.ok) { const C = require('./cuadre'); await C.ofrecer({ tipo: 'vp', regId: id, monto: C.precioVip(PLANES[p] || 'mensual'), etiqueta: `Membresía VIP ${PLANES[p] || 'mensual'} — ${r.nombre || ''}`.trim() }); }
  };
  H.manejadores.va = async (cq) => {
    await H.tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'Enviando...' }).catch(() => {});
    const r = await enviarAvisosFaltantes();
    if (cq.message) await H.tg('editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [[{ text: `✉️ Enviados: ${r.enviados} de ${r.total}`, callback_data: 'x' }]] } }).catch(() => {});
    await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: `Listo: les escribí a ${r.enviados} de ${r.total}.` + (r.fallidos.length ? `\n\nNo pude escribirles (no han activado el bot en Telegram), avísales tú:\n${r.fallidos.map((n) => '• ' + n).join('\n')}` : '') + '\n\nCuando pidan entrar al grupo te llegará un mensaje para aprobar.' }).catch(() => {});
  };
  H.manejadores.vb = async (cq) => {
    const cfg = (await H.leerHoja(HOJA_CONFIG))[0];
    if (!cfg || !cfg.chatId) { await H.tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'Falta configurar el grupo VIP.', show_alert: true }).catch(() => {}); return; }
    await H.tg('sendMessage', { chat_id: cfg.chatId, disable_web_page_preview: true, parse_mode: 'HTML', text: `📝 <b>¿Todavía no te has registrado?</b>\n\nSi estás en este grupo y aún no apareces en el sistema, regístrate aquí para activar tu membresía:\n${URL_PUBLICA()}/vip\n\nCualquier duda, escríbenos al ${TELEFONO_AGENCIA}.` });
    await H.tg('answerCallbackQuery', { callback_query_id: cq.id, text: '📣 Publicado en el grupo VIP' }).catch(() => {});
    if (cq.message) await H.tg('editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [[{ text: '📣 Link de registro publicado', callback_data: 'x' }]] } }).catch(() => {});
  };
  H.manejadores.vo = async (cq, [ced]) => {
    permitidos.set(String(ced), Date.now() + 6 * 3600e3);
    await marcar(cq, '✅ Puede volver a registrarse (6 horas)');
  };
  H.manejadores.vc = async (cq, [id]) => {
    await H.recuperarRegistro(HOJA_REGISTROS, id, cq, 'vip');
    let hecho = false, previo = null;
    await H.cambiarHoja(HOJA_REGISTROS, (filas) => filas.map((f) => {
      if (String(f.id) !== String(id)) return f;
      previo = f.estado; if (f.estado !== 'pendiente') return f; hecho = true;
      return { ...f, estado: 'corregir' };
    }));
    await marcar(cq, hecho ? '✏️ Le pedí que corrija' : `⚠️ Ya estaba ${previo || 'resuelto'}`);
  };
  H.manejadores.vr = async (cq, [id]) => {
    await H.recuperarRegistro(HOJA_REGISTROS, id, cq, 'vip');
    let hecho = false, previo = null;
    await H.cambiarHoja(HOJA_REGISTROS, (filas) => filas.map((f) => {
      if (String(f.id) !== String(id)) return f;
      previo = f.estado; if (f.estado !== 'pendiente') return f; hecho = true;
      return { ...f, estado: 'rechazado', resueltoAt: new Date().toISOString() };
    }));
    await marcar(cq, hecho ? '❌ Rechazado' : `⚠️ Ya estaba ${previo || 'resuelto'}`);
  };

  async function aprobar(id, plan, respaldo) {
    let reg = null, ya = false;
    // Antes de aprobar: tiene que existir el grupo VIP y poder crear el link de un solo uso
    const cfg = (await H.leerHoja(HOJA_CONFIG))[0];
    if (!cfg || !cfg.chatId) return { error: 'Falta configurar el grupo VIP: escribe /vipgrupo dentro del grupo de Telegram.' };
    let link = '';
    try {
      const l = await H.tg('createChatInviteLink', { chat_id: cfg.chatId, member_limit: 1, expire_date: Math.floor(Date.now() / 1000) + 72 * 3600, name: 'vip:' + id });
      link = l.invite_link;
    } catch (e) { return { error: 'No pude crear el link del grupo. ¿El bot es admin con permiso de invitar? (' + e.message.slice(0, 80) + ')' }; }
    await H.cambiarHoja(HOJA_REGISTROS, (filas) => filas.map((f) => {
      if (String(f.id) !== String(id)) return f;
      reg = f; if (f.estado !== 'pendiente') { ya = true; return f; }
      return { ...f, estado: 'aprobado', plan, link, resueltoAt: new Date().toISOString() };
    }));
    if (!reg && respaldo) reg = respaldo; // la hoja no lo tenía: se usa lo que traía el mensaje de Telegram
    if (!reg) return { error: 'No encontré ese registro.' };
    if (ya) return { error: `Ese registro ya estaba ${reg.estado}.` };
    const hoy = H.hoyEC();
    const notas = `Correo: ${reg.correo}`;
    await H.cambiarHoja(HOJA_VIPS, (filas) => {
      const ced = String(reg.cedula).replace(/\D/g, '');
      const idx = filas.findIndex((v) => String(v.cedula || '').replace(/\D/g, '') === ced && esVigente(v));
      if (idx >= 0) { // renovación: la misma persona vuelve a pagar
        const f = filas[idx];
        const nuevas = filas.slice();
        nuevas[idx] = { ...f, name: `${reg.nombre} ${reg.apellido}`, contact: reg.telefono, city: reg.ciudad, plan, joinDate: hoy, status: 'active', removidoVip: '', avisoVip: '', notes: notas, registroId: reg.id };
        return nuevas;
      }
      return [...filas, { id: H.nuevoId(), name: `${reg.nombre} ${reg.apellido}`, contact: reg.telefono, cedula: reg.cedula, city: reg.ciudad, plan, joinDate: hoy, notes: notas, status: 'active', noReconsumo: false, giftPending: false, removidoVip: '', avisoVip: '', telegramId: '', registroId: reg.id }];
    });
    return { ok: true, link, nombre: `${reg.nombre} ${reg.apellido}`, telefono: reg.telefono };
  }


  // Prueba de guardado en Google Sheets: abre https://<tu-bot>/diag/hojas (tarda ~25 segundos). Escribe filas de prueba con
  // distintos contenidos en la hoja "PruebaGuardado" y dice cuáles se guardan y cuánto tarda en verse.
  async function probarGuardado() {
    const HOJA = 'PruebaGuardado';
    const stamp = Date.now().toString(36);
    const casos = [
      { id: stamp + 'a', caso: 'texto normal', valor: 'hola mundo' },
      { id: stamp + 'b', caso: 'json corto', valor: JSON.stringify([{ partido: 'A vs B', pick: 'Gana A', cuota: 1.5 }]) },
      { id: stamp + 'c', caso: 'texto largo 3000', valor: 'x'.repeat(3000) },
      { id: stamp + 'd', caso: 'empieza con +', valor: '+ Más de 2.5' },
      { id: stamp + 'e', caso: 'empieza con =', valor: '=1+1' },
      { id: stamp + 'f', caso: 'saltos de línea y tildes', valor: 'línea 1\nlínea 2 ñ é 🔥' }
    ];
    const out = { escribio: false, resultados: {}, tiempos: [] };
    try {
      await H.cambiarHoja(HOJA, (filas) => [...filas.slice(-20), ...casos]);
      out.escribio = true;
      const t0 = Date.now();
      for (const espera of [1500, 3000, 6000, 12000]) {
        await new Promise((ok) => setTimeout(ok, espera));
        const leidas = await H.leerHoja(HOJA);
        const vistos = casos.filter((c) => leidas.some((f) => String(f.id) === c.id)).map((c) => c.caso);
        out.tiempos.push({ segundos: Math.round((Date.now() - t0) / 1000), filas_vistas: vistos.length + ' de ' + casos.length, faltan: casos.filter((c) => !vistos.includes(c.caso)).map((c) => c.caso) });
        if (vistos.length === casos.length) break;
      }
      out.conclusion = out.tiempos[out.tiempos.length - 1].faltan.length ? 'Google NO guarda los casos que faltan (revisa el Apps Script o ese tipo de contenido).' : 'Todo se guardó: el problema no es el contenido, mira los tiempos.';
    } catch (e) { out.error = String(e.message).slice(0, 200); }
    return out;
  }
  app.get('/diag/hojas', async (req, res) => { res.json(await probarGuardado()); });
  // Al arrancar el bot, corre la prueba solo y te manda el resultado por Telegram (así no tienes que abrir nada)
  setTimeout(async () => {
    try {
      const o = await probarGuardado();
      // solo avisa si Google NO guardó algo (si todo salió bien no molesta)
      if (!o.error && !(o.tiempos || []).some((x, i, arr) => i === arr.length - 1 && x.faltan.length)) return;
      const t = (o.tiempos || []).map((x) => `${x.segundos}s: ${x.filas_vistas}${x.faltan.length ? ' (faltan: ' + x.faltan.join(', ') + ')' : ''}`).join('\n');
      await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: `🔎 Prueba de guardado en Google Sheets\n${o.error ? 'ERROR: ' + o.error : o.conclusion}\n\n${t}` });
    } catch (e) { console.error('Prueba de guardado:', e.message); }
  }, 150 * 1000);

  // Revisión rápida para el jefe: abre https://<tu-bot>/diag/registro y dice qué falla en los registros (no muestra claves)
  app.get('/diag/registro', async (req, res) => {
    const out = { telegram_token: H.TG_TOKEN() ? 'ok' : 'FALTA la variable TELEGRAM_BOT_TOKEN en Railway', telegram_chat_id_jefe: H.TG_ADMIN() ? 'ok' : 'FALTA la variable TELEGRAM_CHAT_ID en Railway' };
    let me = null;
    try { me = await H.tg('getMe', {}); out.bot_telegram = 'ok (@' + me.username + ')'; } catch (e) { out.bot_telegram = 'FALLA: ' + String(e.message).slice(0, 120); }
    if (H.TG_ADMIN() && me) { try { await H.tg('getChat', { chat_id: H.TG_ADMIN() }); out.chat_del_jefe = 'ok (el bot puede escribirte)'; } catch (e) { out.chat_del_jefe = 'FALLA: ' + String(e.message).slice(0, 120) + ' -> abre el bot en Telegram y toca Iniciar'; } }
    try { await H.leerHoja(HOJA_REGISTROS); out.hoja_registros = 'ok'; } catch (e) { out.hoja_registros = 'FALLA al leer Google Sheets: ' + String(e.message).slice(0, 120); }
    try { await H.cambiarHoja(HOJA_REGISTROS, (f) => f); out.escribir_hoja = 'ok'; } catch (e) { out.escribir_hoja = 'FALLA al guardar en Google Sheets: ' + String(e.message).slice(0, 120); }
    try {
      const cfg = (await H.leerHoja(HOJA_CONFIG))[0];
      if (!cfg || !cfg.chatId) out.grupo_vip = 'FALTA: escribe /vipgrupo dentro del grupo VIP de Telegram (sin esto no se puede aprobar a nadie)';
      else {
        out.grupo_vip = 'configurado';
        try { const m = await H.tg('getChatMember', { chat_id: cfg.chatId, user_id: me.id }); out.bot_en_grupo_vip = m.status === 'administrator' ? (m.can_invite_users ? 'ok (admin con permiso de invitar)' : 'ES ADMIN pero SIN permiso "Invitar usuarios": actívaselo') : 'FALLA: el bot no es administrador del grupo VIP (estado: ' + m.status + ')'; }
        catch (e) { out.bot_en_grupo_vip = 'FALLA: ' + String(e.message).slice(0, 120); }
      }
    } catch (e) { out.grupo_vip = 'FALLA al leer la configuración: ' + String(e.message).slice(0, 120); }
    res.json(out);
  });

  app.get('/vip', (req, res) => { res.set('Cache-Control', 'no-store').type('html').send(PAGINA); });

  app.post('/vip/registro', async (req, res) => {
    if (!H.limite(req, res, 3000, 10 * 60 * 1000)) return;
    try {
      if (!H.TG_TOKEN() || !H.TG_ADMIN()) return res.status(500).json({ error: 'El registro no está configurado todavía.' });
      const b = req.body || {};
      const cedula = H.soloDigitos(b.cedula), telefono = H.soloDigitos(b.telefono);
      const nombre = H.limpio(b.nombre), apellido = H.limpio(b.apellido), ciudad = H.limpio(b.ciudad), correo = H.limpio(b.correo, 100).toLowerCase();
      if (cedula.length !== 10) return res.status(400).json({ error: 'La cédula debe tener 10 dígitos.' });
      if (!nombre || !apellido || !ciudad) return res.status(400).json({ error: 'Completa nombre, apellido y ciudad.' });
      if (!/^\S+@\S+\.\S+$/.test(correo)) return res.status(400).json({ error: 'Revisa tu correo electrónico.' });
      if (telefono.length < 9 || telefono.length > 10) return res.status(400).json({ error: 'Revisa tu número de teléfono.' });
      const hoy = H.hoyEC();
      const vipsHoja = await H.leerHoja(HOJA_VIPS);
      const previo = vipsHoja.some((v) => esVigente(v) && !removido(v) && String(v.cedula || '').replace(/\D/g, '') === cedula);
      // Si ya tiene una membresía VIP que NO ha vencido, no puede registrarse otra vez (así nadie "renueva" faltando días y evita el reconsumo).
      // Solo si el jefe lo autoriza con el botón del aviso (vale 6 horas).
      if (!b.registroId && !(permitidos.get(cedula) > Date.now())) {
        const nom = nombreNorm(nombre, apellido);
        const activo = vipsHoja.find((v) => {
          if (!esVigente(v) || removido(v) || String(v.status || 'active') === 'inactive') return false;
          const d = diasRestantes(v, hoy);
          if (d === null || d < 0) return false; // vencido: sí puede volver a registrarse (reconsumo)
          return String(v.cedula || '').replace(/\D/g, '') === cedula || (nom && nombreNorm(v.name, '') === nom);
        });
        if (activo) {
          const vence = venceEl(activo);
          avisarActivo(activo, { nombre, apellido, cedula, telefono }, vence).catch((e) => console.error('Aviso VIP ya activo:', e.message));
          return res.json({ yaActivo: true, hasta: vence });
        }
      }
      let reg = null, repetido = null, corregido = false;
      await H.cambiarHoja(HOJA_REGISTROS, (filas) => {
        // reenvío tras "Pedir corrección": se actualiza el mismo registro y vuelve a pendiente
        const idx = b.registroId ? filas.findIndex((f) => String(f.id) === String(b.registroId) && f.estado === 'corregir') : -1;
        if (idx >= 0) {
          reg = { ...filas[idx], cedula, nombre, apellido, ciudad, correo, telefono, estado: 'pendiente' };
          corregido = true;
          const n = filas.slice(); n[idx] = reg; return n;
        }
        repetido = filas.find((f) => f.cedula === cedula && f.estado === 'pendiente');
        if (repetido) return filas;
        reg = { id: H.nuevoId(), createdAt: new Date().toISOString(), day: hoy, cedula, nombre, apellido, ciudad, correo, telefono, estado: 'pendiente', plan: '', recurrente: !!previo, resueltoAt: '' };
        return [...filas, reg];
      });
      if (repetido) return res.json({ id: repetido.id, repetido: true });
      // Captura del CHAT con el comprobante: obligatoria en el primer envío (no al corregir datos)
      let cmp = null;
      if (!corregido) {
        try { cmp = await require('./comprobantes').procesar(b.comprobante, { tipo: 'vip', registroId: reg.id, nombre: `${nombre} ${apellido}`, telefono }); }
        catch (e) { await H.cambiarHoja(HOJA_REGISTROS, (filas) => filas.filter((f) => f.id !== reg.id)); return res.status(e.status || 400).json({ error: e.message }); }
        if (cmp.rechazo) {
          // No se rechaza: queda en espera y el jefe decide (dar ingreso o rechazar)
          await require('./comprobantes').avisarEnEspera('vip', { nombre: `${nombre} ${apellido}`.trim(), telefono }, cmp.rechazo.motivo, cmp.buf, reg.id);
          return res.json({ id: reg.id, enEspera: true });
        }
      }
      const texto = `${corregido ? '✏️ <b>Registro VIP corregido</b>' : '🆕 <b>Registro VIP</b>'}\n\nNombre: <b>${H.esc(nombre)} ${H.esc(apellido)}</b>\nCédula: ${H.esc(cedula)}\nCiudad: ${H.esc(ciudad)}\nCorreo: ${H.esc(correo)}\nTeléfono: ${H.esc(telefono)}\nIngreso: ${hoy}\n${previo ? '🔁 Esa cédula ya es miembro activo (se renueva)' : '✨ Nuevo'}\n\n${cmp && cmp.atencion ? '\n⚠️ La captura se parece a otra ya usada: revísala.' : ''}\n\nAprueba con el plan que pagó:`;
      const teclado = { inline_keyboard: [[{ text: '✅ Aprobar (mensual)', callback_data: 'vp:' + reg.id + ':m' }], [{ text: '✏️ Pedir corrección', callback_data: 'vc:' + reg.id }, { text: '❌ Rechazar', callback_data: 'vr:' + reg.id }]] };
      // Captura válida y sin sospecha: entra de una, plan mensual (todo es mensual de $50)
      let texto2 = texto, teclado2 = teclado, auto = null;
      if (cmp && !cmp.atencion) {
        auto = await aprobar(reg.id, 'mensual', reg).catch((e) => ({ error: e.message }));
        if (auto && auto.ok) {
          texto2 = texto.split('\n\nAprueba')[0].replace(/^[^\n]*/, '✅ <b>VIP aprobado automático (mensual)</b>') + (auto.link ? `\n\nLink de un solo uso: ${H.esc(auto.link)}` : '');
          teclado2 = null;
          try { const C = require('./cuadre'); await C.ofrecer({ tipo: 'vp', regId: reg.id, monto: C.precioVip('mensual'), etiqueta: `Membresía VIP mensual — ${nombre} ${apellido}`.trim() }); } catch (e) { console.error('Cuadre VIP:', e.message); }
        } else if (auto && auto.error) texto2 = texto + `\n\n⚠️ No pude aprobarlo solo: ${H.esc(auto.error)}`;
      }
      let enviado = false;
      if (cmp && cmp.buf) {
        try {
          const fd = new FormData();
          fd.append('chat_id', String(H.TG_ADMIN())); fd.append('caption', texto2.slice(0, 1020)); fd.append('parse_mode', 'HTML');
          if (teclado2) fd.append('reply_markup', JSON.stringify(teclado2));
          fd.append('photo', new Blob([cmp.buf], { type: 'image/jpeg' }), 'chat.jpg');
          const r = await fetch(`https://api.telegram.org/bot${H.TG_TOKEN()}/sendPhoto`, { method: 'POST', body: fd });
          const j = await r.json().catch(() => ({}));
          enviado = !!j.ok;
          if (!enviado) console.error('VIP sendPhoto:', j.description || r.status);
        } catch (e) { console.error('VIP sendPhoto:', e.message); }
      }
      if (!enviado) await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: texto2, parse_mode: 'HTML', ...(teclado2 ? { reply_markup: teclado2 } : {}) }).catch((e) => console.error('No pude avisar al jefe (VIP):', e.message));
      res.json({ id: reg.id });
    } catch (e) {
      console.error('Registro VIP:', e);
      res.status(500).json({ error: 'No se pudo enviar el registro. Intenta de nuevo en un minuto.' });
    }
  });

  app.get('/vip/estado/:id', async (req, res) => {
    if (!H.limite(req, res, 20000, 10 * 60 * 1000)) return;
    try {
      const reg = (await H.leerHoja(HOJA_REGISTROS)).find((f) => String(f.id) === String(req.params.id));
      if (!reg) return res.json({ estado: 'desconocido' });
      if (reg.estado === 'corregir') return res.json({ estado: 'corregir', datos: { nombre: reg.nombre, apellido: reg.apellido, cedula: reg.cedula, ciudad: reg.ciudad, correo: reg.correo, telefono: reg.telefono } });
      res.json(reg.estado === 'aprobado' ? { estado: 'aprobado', link: reg.link || '', bot: await nombreBot() } : { estado: reg.estado });
    } catch (e) { res.json({ estado: 'pendiente' }); }
  });

  // Revisión de vencidos cada 10 minutos (hace algo solo desde las 9am y si hay alguien vencido).
  // 05-dic-2026: ya no hay VIP (Yandry borra el grupo a mano). Apagada la revisión de vencidos y su mensaje de "reactiva tu membresía".
  // setInterval(() => { procesarVencidos().catch((e) => console.error('vencidos VIP:', e.message)); }, 10 * 60 * 1000);
  // setTimeout(() => { procesarVencidos().catch(() => {}); }, 90 * 1000);
}

module.exports = { montar, enviarAlGrupoVip, VIP_WHATSAPP_JID, diasRestantes, procesarVencidos, sacarVencidos, desactivarMiembro, moverActivos, infoGrupoVip, textoReporteMover };
