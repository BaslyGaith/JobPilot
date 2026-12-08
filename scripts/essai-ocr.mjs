const fs = await import('node:fs');
const { imageToText } = await import('../src/ocr.js');
const { analyzePosting } = await import('../src/paste.js');
const { DEFAULT_TRACKS } = await import('../src/tracks.js');
const t = await imageToText(fs.readFileSync(process.argv[2]));
console.log(t);
const r = analyzePosting(t, { tracks: DEFAULT_TRACKS, profile: { prenom: 'A', nom: 'B' } });
console.log(JSON.stringify({ email: r.email, title: r.title, track: r.track, score: r.score, skills: r.skills.pct, flags: r.flags.map((f) => f.label) }));
process.exit(0);


