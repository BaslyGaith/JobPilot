// Mise à jour automatique : brouillon envoyé par toi ? réponse reçue ?
import { now, isGenericDomain } from './db.js';

export async function syncStatuses(db, gmail) {
  const rows = db.prepare("SELECT * FROM applications WHERE status IN ('brouillon', 'envoyé')").all();
  let sent = 0, replies = 0, removed = 0;
  for (const a of rows) {
    if (a.status === 'brouillon') {
      if (a.gmail_draft_id && await gmail.draftExists(a.gmail_draft_id)) continue;
      const sentAt = await gmail.findSent(a.email);
      if (sentAt) {
        db.prepare("UPDATE applications SET status = 'envoyé', sent_at = ? WHERE id = ?").run(new Date(sentAt).toISOString(), a.id);
        db.prepare("UPDATE offers SET status = 'postulé' WHERE application_id = ?").run(a.id);
        a.status = 'envoyé'; a.sent_at = new Date(sentAt).toISOString();
        sent++;
      } else {
        // Brouillon supprimé sans envoi : on garde la ligne pour ne pas recontacter cette entreprise.
        db.prepare("UPDATE applications SET status = 'brouillon_supprimé' WHERE id = ?").run(a.id);
        removed++;
        continue;
      }
    }
    if (a.status === 'envoyé') {
      // Réponse venant de l'entreprise (son domaine), ou de l'adresse exacte si c'est une messagerie grand public.
      const from = isGenericDomain(a.domain) ? a.email : a.domain;
      const replyAt = await gmail.findReply(from, Date.parse(a.sent_at || a.created_at));
      if (replyAt) {
        db.prepare("UPDATE applications SET status = 'réponse', replied_at = ? WHERE id = ?").run(new Date(replyAt).toISOString(), a.id);
        db.prepare("UPDATE offers SET status = 'réponse' WHERE application_id = ?").run(a.id);
        replies++;
      }
    }
  }
  db.prepare("INSERT INTO kv (key, value) VALUES ('last_sync', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(now()));
  return { checked: rows.length, sent, replies, removed };
}
