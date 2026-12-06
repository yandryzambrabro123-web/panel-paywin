/**
 * PUENTE PANEL PAYWIN <-> GOOGLE SHEETS
 * Recibe peticiones del panel, de las funciones de Win (Vercel) y del bot de WhatsApp (Railway),
 * y lee/escribe en esta hoja de cálculo.
 *
 * SEGURIDAD (desde 2026-12-05):
 *  - Login: el panel manda usuario/contraseña por POST (action "login") y recibe un PASE firmado
 *    que dura 30 días. El panel lo manda en cada lectura (?t=PASE) y escritura (body.token).
 *  - Servidores (Vercel y Railway) usan la llave fija SERVER_TOKEN (archivo Secreto.js).
 *  - Sin pase válido no se lee ni se guarda nada. Emergencia: propiedad del script EXIGIR_PASE = 0
 *    vuelve a abrir todo (modo transición, solo anota en el registro quién llega sin pase).
 */

var DURACION_PASE_MS = 30 * 24 * 3600 * 1000;

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function secretoSesion_() {
  if (typeof PASE_SECRET !== 'undefined' && PASE_SECRET) return PASE_SECRET; // Secreto.js (Vercel tiene el mismo)
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('SESSION_SECRET');
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('SESSION_SECRET', s);
  }
  return s;
}

function firmar_(texto) {
  var bytes = Utilities.computeHmacSha256Signature(texto, secretoSesion_());
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function crearPase_() {
  var vence = String(Date.now() + DURACION_PASE_MS);
  return vence + '.' + firmar_(vence);
}

// true si el pase es la llave de servidores o un pase de sesión válido y vigente.
function paseValido_(pase) {
  pase = String(pase || '');
  if (!pase) return false;
  if (typeof SERVER_TOKEN !== 'undefined' && SERVER_TOKEN && pase === SERVER_TOKEN) return true;
  var partes = pase.split('.');
  if (partes.length !== 2) return false;
  var vence = Number(partes[0]);
  if (!vence || vence < Date.now()) return false;
  return firmar_(partes[0]) === partes[1];
}

// Desde v5 (05-dic-2026) la puerta está CERRADA. Para abrirla de emergencia:
// Configuración del proyecto -> Propiedades del script -> EXIGIR_PASE = 0.
function exigirPase_() {
  return PropertiesService.getScriptProperties().getProperty('EXIGIR_PASE') !== '0';
}

// Devuelve true si se puede seguir. En modo transición deja pasar todo, pero lo anota.
function autorizado_(pase, que) {
  if (paseValido_(pase)) return true;
  if (exigirPase_()) return false;
  console.log('SIN PASE (transición): ' + que);
  return true;
}

function loginOk_(user, password) {
  var props = PropertiesService.getScriptProperties();
  var validUser = props.getProperty('PANEL_USER');
  var validPass = props.getProperty('PANEL_PASSWORD');
  return !!validUser && !!validPass && user === validUser && password === validPass;
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === 'login') {
    // Forma vieja (contraseña en la URL). Se mantiene solo hasta cerrar la puerta.
    if (exigirPase_()) return json_({ success: false, ok: false, error: 'Usa el login nuevo.' });
    var okViejo = loginOk_(p.user, p.password);
    return json_({ success: true, ok: okViejo, token: okViejo ? crearPase_() : '' });
  }
  if (!autorizado_(p.t, 'GET ' + p.sheet)) return json_({ success: false, error: 'no autorizado', data: [] });
  return json_({ success: true, data: getSheetData(p.sheet) });
}

function doPost(e) {
  var body = JSON.parse(e.postData.contents);
  if (body.action === 'login') {
    var ok = loginOk_(body.user, body.password);
    return json_({ success: true, ok: ok, token: ok ? crearPase_() : '' });
  }
  if (!autorizado_(body.token, 'POST ' + body.sheet)) return json_({ success: false, error: 'no autorizado' });
  saveSheetData(body.sheet, body.data);
  return json_({ success: true });
}

function getSheetData(sheetName) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) return [];
  var values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  var headers = values[0];
  var rows = values.slice(1);
  return rows
    .filter(function (row) { return row.some(function (cell) { return cell !== ''; }); })
    .map(function (row) {
      var obj = {};
      headers.forEach(function (h, i) { obj[h] = row[i]; });
      return obj;
    });
}

function saveSheetData(sheetName, dataArray) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  }
  sheet.clear();
  if (!dataArray || dataArray.length === 0) return;
  var headers = Object.keys(dataArray[0]);
  sheet.appendRow(headers);
  var rows = dataArray.map(function (item) {
    return headers.map(function (h) { return item[h]; });
  });
  if (rows.length > 0) {
    sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
  }
}
