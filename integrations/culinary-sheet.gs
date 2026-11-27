// Install in Extensions > Apps Script of the culinary enquiries spreadsheet.
// Script properties: CRM_SECRET, and optionally START_ROW.
const CULINARY_SPREADSHEET_ID = "1IXyn6uhkXHGGPQwlZBCBMflFtUJkF_zQSKQyXKETDug";
const CULINARY_TAB_NAME = "Enquiries";
const CULINARY_CRM_URL = "https://crm-backend-f48x.onrender.com/api/integrations/culinary";
const CULINARY_HEADERS = ["Submitted at", "Name", "Phone", "City / location", "Course of interest", "Message", "Source"];

function culinarySourceKey_(submittedAt, phone, sheetId) {
  const value = [CULINARY_SPREADSHEET_ID, sheetId, submittedAt, phone].join(":");
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value);
  return "culinary:" + bytes.map(byte => (byte & 255).toString(16).padStart(2, "0")).join("");
}

function syncCulinaryEnquiries() {
  const properties = PropertiesService.getScriptProperties();
  const url = CULINARY_CRM_URL;
  const secret = properties.getProperty("CRM_SECRET");
  if (!secret) throw new Error("Set CRM_SECRET in Script properties first.");

  const sheet = SpreadsheetApp.openById(CULINARY_SPREADSHEET_ID).getSheetByName(CULINARY_TAB_NAME);
  if (!sheet) throw new Error("Enquiries tab was not found.");
  const headers = sheet.getRange(1, 1, 1, CULINARY_HEADERS.length).getDisplayValues()[0];
  if (headers.some((value, index) => value.trim() !== CULINARY_HEADERS[index])) {
    throw new Error("Enquiry sheet headers changed; update the integration before importing.");
  }

  // Row 2 in this sheet is a test enquiry. Import real historical rows from row 3.
  const startRow = Math.max(2, Number(properties.getProperty("START_ROW") || 3));
  let lastImportedRow = Math.max(startRow - 1, Number(properties.getProperty("LAST_IMPORTED_ROW") || startRow - 1));
  const lastRow = sheet.getLastRow();
  for (let batch = 0; batch < 5 && lastImportedRow < lastRow; batch++) {
    const firstRow = lastImportedRow + 1;
    const count = Math.min(20, lastRow - lastImportedRow);
    const rows = sheet.getRange(firstRow, 1, count, CULINARY_HEADERS.length).getDisplayValues();
    const timestamps = sheet.getRange(firstRow, 1, count, 1).getValues();
    const items = rows.map((row, index) => ({ row, timestamp: timestamps[index][0] }))
      .filter(entry => entry.row.some(Boolean)).map(({ row, timestamp }) => {
      const submittedAt = timestamp instanceof Date ? timestamp.toISOString() : row[0];
      return {
      sourceKey: culinarySourceKey_(submittedAt, row[2], sheet.getSheetId()),
      submittedAt, name: row[1], phone: row[2],
      location: row[3], course: row[4], message: row[5], source: row[6],
      };
    });
    if (items.length) {
      const response = UrlFetchApp.fetch(url, {
        method: "post", contentType: "application/json",
        headers: { "x-integration-key": secret },
        payload: JSON.stringify({ items }), muteHttpExceptions: true,
      });
      const body = JSON.parse(response.getContentText());
      if (response.getResponseCode() !== 200 || !body.success || body.results.length !== items.length || body.results.some(result => result.result === "error")) {
        throw new Error("CRM import failed at sheet row " + firstRow + ": " + response.getContentText());
      }
    }
    lastImportedRow += count;
    properties.setProperty("LAST_IMPORTED_ROW", String(lastImportedRow));
  }
}

function installCulinarySync() {
  const properties = PropertiesService.getScriptProperties();
  const url = CULINARY_CRM_URL;
  const secret = properties.getProperty("CRM_SECRET");
  if (!secret) throw new Error("Set CRM_SECRET in Script properties first.");
  const health = UrlFetchApp.fetch(url.replace(/\/$/, "") + "/health", {
    headers: { "x-integration-key": secret }, muteHttpExceptions: true,
  });
  const status = JSON.parse(health.getContentText());
  if (health.getResponseCode() !== 200 || !status.ownerReady) throw new Error("CRM integration is not ready: " + health.getContentText());
  ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === "syncCulinaryEnquiries").forEach(trigger => ScriptApp.deleteTrigger(trigger));
  ScriptApp.newTrigger("syncCulinaryEnquiries").timeBased().everyMinutes(5).create();
  syncCulinaryEnquiries();
}
