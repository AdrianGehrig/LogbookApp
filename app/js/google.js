// Google Sheets: Anmeldung im Browser des Nutzers und Zugriff auf die Logbuch-Tabellen.
// Kein Server. Die Berechtigung gilt nur für Dateien, die diese App angelegt hat.
// Dateien werden hier nie gelöscht.
const Google = (() => {
  'use strict';

  // Öffentliche Kennung der App, kein Geheimnis. Ein Clientschlüssel gehört nicht hierher.
  const CLIENT_ID = '886868270269-juhbs3hiifqc4c1us62rn97u547fj88d.apps.googleusercontent.com';
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
  const DRIVE = 'https://www.googleapis.com/drive/v3/files';

  const FORMAT = 'logbook-app', VERSION = 1;
  const TABS = [
    { sheetId: 101, title: 'Einträge' },
    { sheetId: 102, title: 'Einstellungen' },
    { sheetId: 103, title: '_App', hidden: true },
  ];
  const CELL_MAX = 45000;   // Google erlaubt 50.000 Zeichen je Zelle

  // ---------- Anmeldung ----------

  let token = null;         // nur im Arbeitsspeicher
  let expiresAt = 0;
  let script = null;
  let pending = null;       // laufende Anmeldung

  function load() {
    if (script) return script;
    script = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = resolve;
      s.onerror = () => { script = null; s.remove(); reject(new Error('Google ist nicht erreichbar. Bist du online?')); };
      document.head.appendChild(s);
    });
    return script;
  }

  // Muss direkt aus einem Klick heraus aufgerufen werden, sonst blockiert der Browser das Fenster.
  async function signIn() {
    if (token && Date.now() < expiresAt - 60000) return;
    await load();
    if (pending) pending.reject(new Error('Anmeldung neu gestartet.'));
    await new Promise((resolve, reject) => {
      const mine = pending = { reject };
      const done = fn => arg => { if (pending === mine) { pending = null; fn(arg); } };
      google.accounts.oauth2.initTokenClient({
        client_id: CLIENT_ID,
        scope: SCOPE,
        prompt: '',
        callback: done(r => {
          if (r.error) return reject(new Error('Google hat den Zugriff nicht erlaubt.'));
          if (!google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) return reject(new Error('Ohne die Dateiberechtigung geht es nicht.'));
          token = r.access_token;
          expiresAt = Date.now() + Number(r.expires_in) * 1000;
          resolve();
        }),
        error_callback: done(e => reject(new Error(e.type === 'popup_failed_to_open'
          ? 'Das Google-Fenster wurde blockiert. Bitte noch einmal tippen.'
          : 'Anmeldung abgebrochen.'))),
      }).requestAccessToken();
    });
  }

  async function api(method, url, body) {
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new Error('Google ist nicht erreichbar. Bist du online?');
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    if (res.status === 401) token = null;
    const err = new Error(res.status === 401 ? 'Die Anmeldung ist abgelaufen. Bitte noch einmal tippen.'
      : `Google meldet einen Fehler (${res.status}).`);
    err.status = res.status;
    console.error('Google:', res.status, data.error && data.error.message);
    throw err;
  }

  // ---------- Dateien ----------

  const quote = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const prop = (key, value) => `appProperties has { key='${key}' and value='${quote(value)}' }`;

  async function search(condition) {
    const files = [];
    let pageToken = '';
    do {
      const params = new URLSearchParams({
        q: 'trashed = false and ' + condition,
        fields: 'nextPageToken,files(id,name,modifiedTime)', orderBy: 'modifiedTime desc', pageSize: '100',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const data = await api('GET', `${DRIVE}?${params}`);
      files.push(...(data.files || []));
      pageToken = data.nextPageToken || '';
    } while (pageToken);
    return files;
  }

  const list = () => search(prop('logbuch', '1'));
  const find = async logbookId => (await search(prop('logbuchId', logbookId)))[0] || null;

  async function exists(fileId) {
    try {
      return !(await api('GET', `${DRIVE}/${encodeURIComponent(fileId)}?fields=id,trashed`)).trashed;
    } catch (e) {
      if (e.status === 404) return false;
      throw e;
    }
  }

  async function create(logbookId, title) {
    const file = await api('POST', `${DRIVE}?fields=id`, {
      name: title,
      mimeType: 'application/vnd.google-apps.spreadsheet',
      appProperties: { logbuch: '1', logbuchId: logbookId },
    });
    return file.id;
  }

  const url = fileId => `https://docs.google.com/spreadsheets/d/${encodeURIComponent(fileId)}/edit`;

  // ---------- Tabelle ----------

  async function tabs(fileId) {
    const data = await api('GET', `${SHEETS}/${encodeURIComponent(fileId)}?fields=sheets.properties`);
    return data.sheets.map(s => s.properties);
  }

  // Umlaute und Emojis als \uXXXX, damit das Zerschneiden auf mehrere Zellen kein Zeichen trennt
  const toCells = value => {
    const json = JSON.stringify(value).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    return json.match(new RegExp(`[^]{1,${CELL_MAX}}`, 'g'));
  };
  const fromCells = cells => JSON.parse(cells.join(''));

  const cell = v => {
    if (v && typeof v === 'object' && v.date) {
      const [y, m, d] = v.date.split('-').map(Number);
      return { userEnteredValue: { numberValue: Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000) } };
    }
    const s = String(v == null ? '' : v);
    return s ? { userEnteredValue: { stringValue: s.length > CELL_MAX ? s.slice(0, CELL_MAX).replace(/[\ud800-\udbff]$/, '') + '…' : s } } : {};
  };

  // tables: { entries: [[…]], settings: [[…]] } zum Ansehen, data: { logbook, entries } exakt zum Wiederherstellen.
  // Alles geht in einer einzigen Anfrage raus: Google übernimmt sie ganz oder gar nicht.
  async function write(fileId, tables, data, rev) {
    const appRows = [
      [FORMAT, String(VERSION), rev, new Date().toISOString()],
      ['logbook', ...toCells(data.logbook)],
      ...data.entries.map(e => ['entry', ...toCells(e)]),
    ];
    const content = [tables.entries, tables.settings, appRows];
    const current = await tabs(fileId);
    const requests = [];
    const fresh = !current.some(p => TABS.some(t => t.sheetId === p.sheetId));
    TABS.forEach((t, i) => {
      const rows = content[i];
      const old = current.find(p => p.sheetId === t.sheetId);
      const grid = (old && old.gridProperties) || {};
      const gridProperties = {
        rowCount: Math.max(rows.length + 20, grid.rowCount || 0),
        columnCount: Math.max(10, grid.columnCount || 0, ...rows.map(r => r.length)),
      };
      if (!old) {
        // Den Titel kann der Nutzer inzwischen für ein eigenes Blatt verwenden
        const title = current.some(p => p.title === t.title) ? `${t.title} (${rev.slice(-4)})` : t.title;
        requests.push({ addSheet: { properties: { sheetId: t.sheetId, title, hidden: !!t.hidden, gridProperties: { ...gridProperties, frozenRowCount: i === 0 ? 1 : 0 } } } });
        if (!t.hidden) {
          requests.push({ repeatCell: { range: { sheetId: t.sheetId }, cell: { userEnteredFormat: { wrapStrategy: 'WRAP', verticalAlignment: 'TOP' } }, fields: 'userEnteredFormat(wrapStrategy,verticalAlignment)' } });
          const bold = i === 0 ? { startRowIndex: 0, endRowIndex: 1 } : { startColumnIndex: 0, endColumnIndex: 1 };
          requests.push({ repeatCell: { range: { sheetId: t.sheetId, ...bold }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: 'userEnteredFormat.textFormat.bold' } });
          requests.push({ updateDimensionProperties: { range: { sheetId: t.sheetId, dimension: 'COLUMNS', startIndex: 1, endIndex: 10 }, properties: { pixelSize: 220 }, fields: 'pixelSize' } });
        }
      } else {
        requests.push({ updateSheetProperties: { properties: { sheetId: t.sheetId, gridProperties }, fields: 'gridProperties(rowCount,columnCount)' } });
        requests.push({ updateCells: { range: { sheetId: t.sheetId }, fields: 'userEnteredValue' } });
      }
      if (i === 0) {
        requests.push({ repeatCell: {
          range: { sheetId: t.sheetId, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 },
          cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'dd.mm.yyyy' } } }, fields: 'userEnteredFormat.numberFormat',
        } });
      }
      requests.push({ updateCells: {
        start: { sheetId: t.sheetId, rowIndex: 0, columnIndex: 0 },
        rows: rows.map(r => ({ values: r.map(cell) })), fields: 'userEnteredValue',
      } });
    });
    // Das leere Standardblatt einer neuen Tabelle
    if (fresh && current.length === 1) requests.push({ deleteSheet: { sheetId: current[0].sheetId } });
    await api('POST', `${SHEETS}/${encodeURIComponent(fileId)}:batchUpdate`, { requests });
  }

  // Liefert { rev, savedAt, logbook, entries }, null (noch nichts gesichert) oder { corrupt: true }.
  async function read(fileId) {
    const tab = (await tabs(fileId)).find(p => p.sheetId === 103);
    if (!tab) return null;
    const range = encodeURIComponent(`'${tab.title.replace(/'/g, "''")}'`);
    const data = await api('GET', `${SHEETS}/${encodeURIComponent(fileId)}/values/${range}?valueRenderOption=UNFORMATTED_VALUE`);
    const rows = data.values || [];
    if (!rows.length) return null;
    const [format, version, rev, savedAt] = rows[0];
    if (format !== FORMAT) return { corrupt: true };
    if (Number(version) > VERSION) throw new Error('Die Tabelle stammt von einer neueren App-Version. Bitte aktualisiere die App.');
    try {
      const body = rows.slice(1).filter(r => r.length);
      return {
        rev, savedAt,
        logbook: fromCells(body.find(r => r[0] === 'logbook').slice(1)),
        entries: body.filter(r => r[0] === 'entry').map(r => fromCells(r.slice(1))),
      };
    } catch (e) {
      return { corrupt: true };
    }
  }

  return { load, signIn, list, find, exists, create, url, read, write };
})();
