const fs = require('fs');
const path = require('path');
const axios = require('axios');
const FormData = require('form-data');
const setting = require('../setting');
const UPLOAD_URL = String(setting.uploadBase).replace(/\/+$/, '') + '/uploads';
function internalHeaders() {
  return setting.uploadHeaders || {};
}
const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp',
  '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.3gp': 'video/3gpp',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.csv': 'text/csv', '.json': 'application/json',
  '.zip': 'application/zip', '.rar': 'application/vnd.rar', '.7z': 'application/x-7z-compressed',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
async function uploadFile(filePath, opts = {}) {
  try {
    const form = new FormData();
    const ext = path.extname(filePath).toLowerCase();
    form.append('file', fs.createReadStream(filePath), {
      filename: path.basename(filePath),
      contentType: MIME[ext] || 'application/octet-stream',
    });
    const { data } = await axios.post(UPLOAD_URL, form, {
      headers: {
        ...form.getHeaders(),
        ...internalHeaders(),
        Accept: 'application/json, text/plain, */*',
      },
      timeout: opts.timeout || 120000,
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
    });
    if (data && data.success === false) throw new Error(data.message || 'Upload gagal');
    return data;
  } catch (err) {
    if (err.response) {
      throw new Error(`Upload gagal (${err.response.status}): ${err.response.data?.message || JSON.stringify(err.response.data)}`);
    }
    throw new Error(err.message.startsWith('Upload gagal') ? err.message : 'Upload gagal: ' + err.message);
  }
}
function extractUrl(data) {
  if (!data) return null;
  if (typeof data === 'string') return /^https?:\/\
  if (Array.isArray(data)) {
    for (const item of data) {
      const found = extractUrl(item);
      if (found) return found;
    }
    return null;
  }
  if (typeof data === 'object') {
    const preferredKeys = ['url', 'directUrl', 'fileUrl', 'file', 'link'];
    for (const k of preferredKeys) {
      if (typeof data[k] === 'string' && /^https?:\/\
    }
    for (const k of Object.keys(data)) {
      const found = extractUrl(data[k]);
      if (found) return found;
    }
  }
  return null;
}
module.exports = { uploadFile, extractUrl };
if (require.main === module) {
  const targetFile = process.argv[2] || './contoh.png';
  uploadFile(targetFile)
    .then((data) => console.log('Data:', data))
    .catch((err) => console.error('Error:', err.message));
}
