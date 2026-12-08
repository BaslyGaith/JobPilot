// Construction d'un e-mail MIME (texte + CV en pièce jointe), encodé pour l'API Gmail.
import crypto from 'node:crypto';

/** Encode un en-tête non ASCII (RFC 2047), ex. « Candidature – Développeur ». */
export function encodeHeader(value) {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

const wrap76 = (b64) => b64.replace(/.{1,76}/g, '$&\r\n').trimEnd();

export function buildMime({ from, to, subject, body, attachment }) {
  const boundary = `jobpilot_${crypto.randomBytes(12).toString('hex')}`;
  const lines = [
    ...(from ? [`From: ${from}`] : []),
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(Buffer.from(body.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64')),
  ];
  if (attachment) {
    const name = encodeHeader(attachment.filename);
    lines.push(
      `--${boundary}`,
      `Content-Type: ${attachment.mimeType || 'application/octet-stream'}; name="${name}"`,
      `Content-Disposition: attachment; filename="${name}"`,
      'Content-Transfer-Encoding: base64',
      '',
      wrap76(Buffer.from(attachment.content).toString('base64')),
    );
  }
  lines.push(`--${boundary}--`, '');
  return lines.join('\r\n');
}

export const toBase64Url = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
