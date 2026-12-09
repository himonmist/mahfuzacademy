/* Drag-and-drop reordering of a module's materials, assignments and quizzes (admin course page).
   Rows move only among rows of the same type in the same module; "Save order" posts the new id list. */
(function () {
  let dragged = null;
  document.querySelectorAll('.mod-card .ml').forEach((list) => {
    const save = list.querySelector('.order-save');
    if (!save) return;
    list.addEventListener('dragstart', (ev) => {
      const row = ev.target.closest('.li[draggable]');
      if (!row) return;
      dragged = row;
      row.classList.add('dragging');
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', row.dataset.id);
    });
    list.addEventListener('dragend', () => { if (dragged) dragged.classList.remove('dragging'); dragged = null; });
    list.addEventListener('dragover', (ev) => {
      if (!dragged || !list.contains(dragged)) return;
      const over = ev.target.closest('.li[data-order-type]');
      if (!over || over === dragged || over.dataset.orderType !== dragged.dataset.orderType) return;
      ev.preventDefault();
      const r = over.getBoundingClientRect();
      over.parentNode.insertBefore(dragged, ev.clientY > r.top + r.height / 2 ? over.nextSibling : over);
    });
    list.addEventListener('drop', (ev) => {
      if (!dragged || !list.contains(dragged)) return;
      ev.preventDefault();
      const type = dragged.dataset.orderType;
      const ids = [...list.querySelectorAll(`.li[data-order-type="${type}"]`)].map((x) => x.dataset.id);
      save.action = `/admin/entries/${type}/order`;
      save.querySelector('[name=ids]').value = ids.join(',');
      save.hidden = false;
      list.querySelectorAll('.order-btns').forEach((b) => { b.style.visibility = 'hidden'; });
    });
  });
})();
