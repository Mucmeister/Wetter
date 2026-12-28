// Kontaktangaben für Impressum und Datenschutz. Kodiert abgelegt, damit Name und Anschrift nicht im Klartext im öffentlichen Repo stehen
// (Wunsch Christian 28.12.2026: nicht über Suchmaschinen auffindbar). Auch in Commits, Kommentaren und Doku nicht im Klartext nennen.
const Z = ['Q2hyaXN0aWFuIEJlw59lcg==', 'Qm9nZW5zdHIuIDI=', 'ODE2NzUgTcO8bmNoZW4='], M = 'ODMwMEBnbXguZGU=';
const lesen = s => new TextDecoder().decode(Uint8Array.from(atob(s), c => c.charCodeAt(0)));
document.querySelectorAll('[data-kontakt]').forEach(el => {
  el.textContent = '';
  Z.forEach(z => el.append(lesen(z), document.createElement('br')));
  const a = document.createElement('a'); a.href = 'mailto:' + lesen(M); a.textContent = lesen(M);
  el.append('E-Mail: ', a);
});
