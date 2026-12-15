// MEGA SORTEO (Gran apertura ECUAZINO) -- registro público (15-dic-2026).
// La persona entra a /sorteo, pone su nombre, el ID de su cuenta y su teléfono, y al instante recibe su CÓDIGO y la imagen
// del boleto (4x5) para guardar. El mismo registro:
//   - se guarda en la hoja "Sorteo" del Excel (la misma que ve la sección Sorteo del panel), y
//   - le llega al jefe por Telegram con la imagen del boleto y un botón para abrir el WhatsApp de esa persona
//     (para mandarle el boleto y subir el estado).
// El código lo da el servidor (PW-001, PW-002, ...): nadie puede escogerlo. Si la misma persona vuelve a entrar con el mismo ID o
// el mismo teléfono, se le muestra el MISMO código (no se le crea otro y no se vuelve a avisar al jefe).
const fs = require('fs');
const path = require('path');

const HOJA = 'Sorteo';
const FECHA_SORTEO = '24 DE DICIEMBRE DE 2026';
const LINK_ECUAZINO = 'https://ecuazino.com/register/PAYWIN?code=GANADOR';
let H = null;
let sharp = null;
try { sharp = require('sharp'); } catch (e) { console.error('Sorteo: sin sharp, el boleto saldrá solo en la pantalla del cliente:', e.message); }

const esc = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const URL_PUBLICA = () => String(process.env.PUBLIC_URL || 'https://panel-paywin-production.up.railway.app').replace(/\/$/, '');
const logoB64 = () => { try { return fs.readFileSync(path.join(__dirname, 'assets', 'logo-paywin.png')).toString('base64'); } catch (e) { return ''; } };

function waNumero(tel) {
  let d = String(tel || '').replace(/\D/g, '');
  if (d.length < 9) return '';
  if (d.startsWith('593')) return d;
  if (d.startsWith('0')) d = d.slice(1);
  return '593' + d;
}
function mensajeWa(x) {
  const primero = String(x.nombre || '').trim().split(/\s+/)[0] || '';
  return `¡Hola ${primero}! 🎉 Ya estás participando en el *MEGA SORTEO · Gran Apertura ECUAZINO*.\n\n🎟️ Tu código es: *${x.codigo}*\n\nGuarda este código: con él participas en el sorteo del *24 de diciembre de 2026* por $150 en recarga, una botella de Buchanan's y un paquete premium de streaming. ¡Mucha suerte! 🍀\n\n— PayWin`;
}
// tamaño de letra para que un texto en negrita (DejaVu Sans Bold, ~0.72em por letra mayúscula) quepa en "ancho"
const tam = (texto, max, ancho, k) => Math.max(18, Math.min(max, Math.floor(ancho / (Math.max(1, String(texto).length) * (k || 0.68)))));

function boletoSVG({ nombre, jugadorId, codigo }) {
  const W = 1080, H2 = 1350, F = 'font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif"';
  const logo = logoB64();
  const nom = String(nombre).toUpperCase();
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H2}" viewBox="0 0 ${W} ${H2}">
<defs><radialGradient id="g" cx="50%" cy="14%" r="60%"><stop offset="0" stop-color="#7a5a16" stop-opacity=".8"/><stop offset="1" stop-color="#0b0904" stop-opacity="0"/></radialGradient>
<clipPath id="c"><circle cx="540" cy="150" r="105"/></clipPath></defs>
<rect width="${W}" height="${H2}" fill="#0b0904"/><rect width="${W}" height="${H2}" fill="url(#g)"/>
<rect x="28" y="28" width="${W - 56}" height="${H2 - 56}" fill="none" stroke="#a07a2c" stroke-width="2"/>
${logo ? `<image href="data:image/png;base64,${logo}" xlink:href="data:image/png;base64,${logo}" x="435" y="45" width="210" height="210" clip-path="url(#c)"/>` : ''}
<g text-anchor="middle" ${F} font-weight="700">
<text x="540" y="340" font-size="62" fill="#E2B84B">MEGA SORTEO</text>
<text x="540" y="392" font-size="30" font-weight="400" fill="#F8E7A8">GRAN APERTURA ECUAZINO</text>
<text x="540" y="500" font-size="42" fill="#F8E7A8">¡YA ESTÁS PARTICIPANDO!</text>
<rect x="90" y="545" width="900" height="330" rx="34" fill="#18130a" stroke="#E2B84B" stroke-width="3"/>
<text x="540" y="606" font-size="28" font-weight="400" fill="#d6c8a0">TU CÓDIGO</text>
<text x="540" y="772" font-size="${tam(codigo, 190, 760, 0.7)}" fill="#E2B84B">${esc(codigo)}</text>
<text x="540" y="836" font-size="26" font-weight="400" fill="#d6c8a0">guarda esta imagen: es tu boleto</text>
<text x="540" y="950" font-size="${tam(nom, 48, 900, 0.72)}" fill="#F8E7A8">${esc(nom)}</text>
<text x="540" y="998" font-size="30" font-weight="400" fill="#d6c8a0">ID ${esc(jugadorId)}</text>
<text x="540" y="1078" font-size="32" fill="#E2B84B">PREMIOS</text>
<text x="540" y="1124" font-size="27" font-weight="400" fill="#F8E7A8">$150 en recarga · Botella de Buchanan's</text>
<text x="540" y="1166" font-size="27" font-weight="400" fill="#F8E7A8">Paquete premium de streaming (3 meses)</text>
<rect x="90" y="1204" width="900" height="92" rx="24" fill="#E2B84B"/>
<text x="540" y="1266" font-size="${tam('SORTEO: ' + FECHA_SORTEO, 40, 840, 0.72)}" fill="#0b0904">SORTEO: ${FECHA_SORTEO}</text>
</g></svg>`;
}
async function boletoPNG(x) {
  if (!sharp) return null;
  try { return await sharp(Buffer.from(boletoSVG(x))).png().toBuffer(); }
  catch (e) { console.error('Sorteo: no pude dibujar el boleto:', e.message); return null; }
}

function siguienteCodigo(filas) {
  const usados = new Set(filas.map((f) => String(f.codigo || '').toUpperCase()));
  let max = 0;
  usados.forEach((c) => { const m = /^PW-(\d+)$/.exec(c); if (m) max = Math.max(max, Number(m[1])); });
  let n = max + 1, c;
  do { c = 'PW-' + String(n).padStart(3, '0'); n++; } while (usados.has(c));
  return c;
}

async function avisarJefe(reg, total, png) {
  if (!H.TG_TOKEN() || !H.TG_ADMIN()) return;
  const num = waNumero(reg.telefono);
  const texto = `🎟️ <b>Nuevo registro del sorteo</b>\n\nNombre: <b>${H.esc(reg.nombre)}</b>\nID: ${H.esc(reg.jugadorId)}\nTeléfono: ${H.esc(reg.telefono)}\nCódigo: <b>${H.esc(reg.codigo)}</b>\n\nYa van ${total} participante${total === 1 ? '' : 's'}.\nSe registró solo desde el link. Mándale el boleto por WhatsApp y súbelo a tu estado.`;
  const teclado = num ? { inline_keyboard: [[{ text: '💬 Abrir su WhatsApp con el mensaje', url: `https://wa.me/${num}?text=${encodeURIComponent(mensajeWa(reg))}` }]] } : null;
  if (png) {
    const fd = new FormData();
    fd.append('chat_id', H.TG_ADMIN());
    fd.append('caption', texto.slice(0, 1020));
    fd.append('parse_mode', 'HTML');
    if (teclado) fd.append('reply_markup', JSON.stringify(teclado));
    fd.append('photo', new Blob([png], { type: 'image/png' }), `sorteo-${reg.codigo}.png`);
    const r = await fetch(`https://api.telegram.org/bot${H.TG_TOKEN()}/sendPhoto`, { method: 'POST', body: fd });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error('Telegram sendPhoto: ' + (j.description || r.status));
  } else {
    await H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: texto, parse_mode: 'HTML', ...(teclado ? { reply_markup: teclado } : {}) });
  }
}

const PAGINA = () => `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Mega Sorteo · PayWin</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:#0b0904;background-image:radial-gradient(circle at 50% 0,#4a3510 0,#0b0904 55%);color:#f8e7a8;font-family:Inter,system-ui,sans-serif;display:flex;justify-content:center;padding:22px 16px 40px}
.w{width:100%;max-width:440px;text-align:center}img.l{width:120px;height:120px;border-radius:50%;margin-top:6px}h1{font-size:26px;margin:14px 0 2px;color:#E2B84B}
p{color:#d6c8a0;font-size:14px;line-height:1.45;margin:6px 0}.c{background:#18130a;border:1px solid rgba(226,184,75,.4);border-radius:16px;padding:20px;margin-top:16px;text-align:left}
label{display:block;font-size:12.5px;color:#d6c8a0;margin:14px 0 6px}label:first-child{margin-top:0}input{width:100%;padding:13px;border-radius:10px;border:1px solid #4a3a18;background:#0b0904;color:#f8e7a8;font-size:16px}
input:focus{outline:2px solid #E2B84B;border-color:transparent}button,a.b{display:block;width:100%;margin-top:20px;padding:14px;border:0;border-radius:12px;background:linear-gradient(180deg,#F8E7A8,#C9962E);color:#1a1204;font-weight:800;font-size:16px;text-align:center;text-decoration:none;cursor:pointer}
button:disabled{opacity:.5}.e{color:#ff8a8a;font-size:13.5px;margin-top:12px}.hp{position:absolute;left:-9999px}
.cod{font-size:54px;font-weight:800;color:#E2B84B;text-align:center;letter-spacing:2px;margin:6px 0}.pz{font-size:13px;color:#d6c8a0;text-align:center;margin-top:10px}
img.b{width:100%;border-radius:12px;border:1px solid rgba(226,184,75,.4);margin-top:12px}a.s{color:#E2B84B;font-size:13px}
</style></head><body><div class="w">
<img class="l" src="data:image/png;base64,${logoB64()}" alt="PayWin">
<h1>MEGA SORTEO</h1><p><b>Gran apertura ECUAZINO</b></p>
<p>$150 en recarga · Botella de Buchanan's · Paquete premium de streaming</p>
<p>Sorteo: <b>24 de diciembre de 2026</b></p>
<div class="c" id="f"><label>Nombre completo</label><input id="n" autocomplete="name" maxlength="80">
<label>ID de tu cuenta ECUAZINO</label><input id="i" inputmode="numeric" autocomplete="off" maxlength="20">
<label>Teléfono (WhatsApp)</label><input id="t" type="tel" inputmode="tel" placeholder="09XXXXXXXX" maxlength="14">
<input class="hp" id="w" tabindex="-1" autocomplete="off">
<button id="b">Obtener mi código</button><div class="e" id="e"></div>
<p style="text-align:center;margin-top:14px">¿Aún no tienes cuenta? <a class="s" href="${LINK_ECUAZINO}" target="_blank" rel="noopener">Regístrate en ECUAZINO aquí</a></p></div>
<div class="c" id="ok" style="display:none"><p style="text-align:center;margin:0">¡Listo, <b id="nm"></b>! Ya estás participando 🎉</p><div class="cod" id="cd"></div>
<p class="pz" id="rep"></p><img class="b" id="im" alt="Tu boleto" style="display:none"><a class="b" id="dl" download style="display:none">💾 Guardar mi boleto</a>
<p class="pz">Guarda tu código: es tu boleto para el sorteo.</p></div></div>
<script>
const $=(x)=>document.getElementById(x);
$('b').onclick=async()=>{
  const nombre=$('n').value.trim(),id=$('i').value.trim(),tel=$('t').value.trim();
  $('e').textContent='';
  if(nombre.length<3){$('e').textContent='Escribe tu nombre completo.';return;}
  if(id.length<3){$('e').textContent='Escribe el ID de tu cuenta ECUAZINO.';return;}
  if(tel.replace(/\\D/g,'').length<9){$('e').textContent='Revisa tu número de teléfono.';return;}
  $('b').disabled=true;$('b').textContent='Registrando...';
  try{
    const r=await fetch('/sorteo/registro',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({nombre,jugadorId:id,telefono:tel,web:$('w').value})});
    const j=await r.json().catch(()=>({}));
    if(!r.ok||!j.codigo)throw new Error(j.error||'No se pudo registrar. Intenta de nuevo.');
    $('f').style.display='none';$('ok').style.display='block';$('nm').textContent=j.nombre||nombre;$('cd').textContent=j.codigo;
    if(j.repetido)$('rep').textContent='Ya estabas registrado: este es tu mismo código.';
    if(j.imagen){$('im').src=j.imagen;$('im').style.display='block';$('dl').href=j.imagen;$('dl').download='sorteo-'+j.codigo+'.png';$('dl').style.display='block';}
  }catch(e){$('e').textContent=e.message;$('b').disabled=false;$('b').textContent='Obtener mi código';}
};
</script></body></html>`;

function montar(app, stakes) {
  H = stakes;
  app.get('/sorteo', (req, res) => { res.set('Cache-Control', 'no-store').type('html').send(PAGINA()); });
  app.post('/sorteo/registro', async (req, res) => {
    if (!H.limite(req, res, 12, 10 * 60 * 1000)) return;
    try {
      const b = req.body || {};
      if (b.web) return res.json({ codigo: 'PW-000', nombre: 'participante' }); // trampa para robots: no guarda ni avisa
      const nombre = H.limpio(b.nombre, 80);
      const jugadorId = H.limpio(b.jugadorId, 20).replace(/\s+/g, '');
      const telefono = H.soloDigitos(b.telefono);
      if (nombre.length < 3) return res.status(400).json({ error: 'Escribe tu nombre completo.' });
      if (jugadorId.length < 3) return res.status(400).json({ error: 'Escribe el ID de tu cuenta ECUAZINO.' });
      if (telefono.length < 9 || telefono.length > 13) return res.status(400).json({ error: 'Revisa tu número de teléfono.' });
      const tel9 = telefono.slice(-9);
      let reg = null, repetido = false, total = 0;
      await H.cambiarHoja(HOJA, (filas) => {
        const igual = filas.find((f) => String(f.jugadorId) === jugadorId || String(f.telefono || '').replace(/\D/g, '').slice(-9) === tel9);
        if (igual) { reg = igual; repetido = true; total = filas.length; return filas; }
        reg = { id: H.nuevoId(), nombre, jugadorId, telefono, codigo: siguienteCodigo(filas), enviado: false, createdAt: new Date().toISOString(), origen: 'link' };
        total = filas.length + 1;
        return [...filas, reg];
      });
      const png = await boletoPNG(reg);
      if (!repetido) {
        try { await avisarJefe(reg, total, png); }
        catch (e) { console.error('Sorteo: no pude avisar al jefe:', e.message); require('./alertas').avisar('sorteo-aviso', `Se registró ${reg.nombre} en el sorteo (código ${reg.codigo}, tel ${reg.telefono}) pero no pude avisarte por Telegram: ${e.message}`, { cooldownMin: 5 }).catch(() => {}); }
      }
      res.json({ codigo: reg.codigo, nombre: reg.nombre, repetido, imagen: png ? 'data:image/png;base64,' + png.toString('base64') : '' });
    } catch (e) {
      console.error('Registro del sorteo:', e);
      res.status(500).json({ error: 'No se pudo registrar. Intenta de nuevo.' });
    }
  });
}

module.exports = { montar, boletoSVG, boletoPNG, siguienteCodigo, waNumero, mensajeWa, URL_PUBLICA };
