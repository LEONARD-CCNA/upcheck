// The snapshot can't save anything, so forms say so instead of failing.
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const note = document.querySelector('.snapshot-note');
  note.classList.add('snapshot-note-flash');
  note.scrollIntoView({ behavior: 'smooth' });
});
