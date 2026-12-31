const EDGE_SIZE = 72;
const MAX_SCROLL_SPEED = 480;
const DRAG_THRESHOLD = 6;

export function attachDragReorder(list, { rowSelector, onCommit }) {
  let active = null;
  let frame = null;
  let lastFrameTime = 0;

  const rows = () => [...list.children].filter((node) => node.matches(rowSelector));

  function stopAutoScroll() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    lastFrameTime = 0;
  }

  function placePlaceholder(clientY) {
    if (!active?.placeholder) return;
    const target = rows().find((row) => row !== active.source && clientY < row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2);
    if (target) list.insertBefore(active.placeholder, target);
    else list.append(active.placeholder);
  }

  function updateFloatingRow(clientY) {
    if (!active?.dragged) return;
    active.lastY = clientY;
    active.source.style.top = `${clientY - active.grabOffset}px`;
    placePlaceholder(clientY);
  }

  function scrollDirection(clientY) {
    if (clientY < EDGE_SIZE) return -1;
    if (clientY > window.innerHeight - EDGE_SIZE) return 1;
    return 0;
  }

  function scrollFrame(time) {
    if (!active?.dragged) {
      stopAutoScroll();
      return;
    }
    const direction = scrollDirection(active.lastY);
    if (!direction) {
      stopAutoScroll();
      return;
    }
    const distance = direction < 0 ? active.lastY : window.innerHeight - active.lastY;
    const strength = Math.max(0, Math.min(1, (EDGE_SIZE - distance) / EDGE_SIZE));
    const elapsed = lastFrameTime ? Math.min(time - lastFrameTime, 32) : 16;
    lastFrameTime = time;
    const before = window.scrollY;
    window.scrollBy(0, direction * MAX_SCROLL_SPEED * strength * elapsed / 1000);
    if (window.scrollY === before) {
      stopAutoScroll();
      return;
    }
    placePlaceholder(active.lastY);
    frame = requestAnimationFrame(scrollFrame);
  }

  function updateAutoScroll() {
    if (!active?.dragged || !scrollDirection(active.lastY)) {
      stopAutoScroll();
      return;
    }
    if (frame === null) frame = requestAnimationFrame(scrollFrame);
  }

  function restoreDom(session, order = session.originalOrder) {
    session.placeholder?.remove();
    for (const row of order) list.append(row);
    if (session.originalStyle === null) session.source.removeAttribute("style");
    else session.source.setAttribute("style", session.originalStyle);
    session.source.classList.remove("dragging-row");
    session.source.removeAttribute("aria-grabbed");
    list.classList.remove("drag-active");
    document.documentElement.classList.remove("drag-selecting");
  }

  function isInsideList(clientX, clientY) {
    const rect = list.getBoundingClientRect();
    return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
  }

  function finish(commit, point) {
    if (!active) return;
    const session = active;
    const canCommit = commit && session.dragged && point && isInsideList(point.clientX, point.clientY);
    if (canCommit) updateFloatingRow(point.clientY);

    let order = session.originalOrder;
    let ids = null;
    if (canCommit) {
      const children = [...list.children];
      const placeholderIndex = children.indexOf(session.placeholder);
      const next = children.filter((node) => node !== session.source && node !== session.placeholder && node.matches(rowSelector));
      const insertAt = children.slice(0, placeholderIndex).filter((node) => node !== session.source && node !== session.placeholder && node.matches(rowSelector)).length;
      next.splice(insertAt, 0, session.source);
      ids = next.map((row) => row.dataset.id);
      const unchanged = ids.length === session.originalIds.length && ids.every((id, index) => id === session.originalIds[index]);
      order = unchanged ? session.originalOrder : next;
      if (unchanged) ids = null;
    }

    active = null;
    stopAutoScroll();
    window.removeEventListener("scroll", handleScroll);
    window.removeEventListener("blur", cancelActive);
    window.removeEventListener("orientationchange", cancelActive);
    window.removeEventListener("pagehide", cancelActive);
    document.removeEventListener("visibilitychange", handleVisibility);
    document.removeEventListener("keydown", handleKeydown);
    document.removeEventListener("pointerdown", handleAdditionalPointerDown, true);
    try {
      if (session.handle.hasPointerCapture(session.pointerId)) session.handle.releasePointerCapture(session.pointerId);
    } catch {
      // Capture may already have been released by the browser.
    }
    restoreDom(session, order);
    if (ids) onCommit(ids);
  }

  function cancelActive() {
    finish(false);
  }

  function handleScroll() {
    if (active?.dragged) placePlaceholder(active.lastY);
  }

  function handleVisibility() {
    if (document.visibilityState !== "visible") cancelActive();
  }

  function handleKeydown(event) {
    if (event.key === "Escape") cancelActive();
  }

  function handleAdditionalPointerDown(event) {
    if (active && event.pointerId !== active.pointerId) cancelActive();
  }

  function beginDrag(clientY) {
    const session = active;
    if (!session) return;
    const rect = session.source.getBoundingClientRect();
    session.placeholder = document.createElement("li");
    session.placeholder.className = "drag-placeholder";
    session.placeholder.dataset.role = "drag-placeholder";
    session.placeholder.setAttribute("aria-hidden", "true");
    session.placeholder.style.height = `${rect.height}px`;
    list.insertBefore(session.placeholder, session.source);
    session.source.classList.add("dragging-row");
    session.source.setAttribute("aria-grabbed", "true");
    session.source.style.position = "fixed";
    session.source.style.left = `${rect.left}px`;
    session.source.style.top = `${rect.top}px`;
    session.source.style.width = `${rect.width}px`;
    session.source.style.height = `${rect.height}px`;
    session.source.style.margin = "0";
    session.source.style.zIndex = "1000";
    session.source.style.pointerEvents = "none";
    list.classList.add("drag-active");
    document.documentElement.classList.add("drag-selecting");
    session.grabOffset = session.startY - rect.top;
    session.dragged = true;
    updateFloatingRow(clientY);
    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("blur", cancelActive);
    window.addEventListener("orientationchange", cancelActive);
    window.addEventListener("pagehide", cancelActive);
    document.addEventListener("visibilitychange", handleVisibility);
    document.addEventListener("keydown", handleKeydown);
  }

  const listeners = [];
  for (const handle of list.querySelectorAll("[data-role=drag-handle]")) {
    const row = handle.closest(rowSelector);
    if (!row) continue;
    const onPointerDown = (event) => {
      if (active || event.isPrimary === false || event.button !== 0) return;
      active = {
        handle,
        source: row,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastY: event.clientY,
        originalStyle: row.getAttribute("style"),
        originalOrder: rows(),
        originalIds: rows().map((item) => item.dataset.id),
        dragged: false,
        placeholder: null,
      };
      document.addEventListener("pointerdown", handleAdditionalPointerDown, true);
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        active = null;
      }
    };
    const onPointerMove = (event) => {
      if (!active || active.handle !== handle || active.pointerId !== event.pointerId) return;
      if (!active.dragged && Math.hypot(event.clientX - active.startX, event.clientY - active.startY) >= DRAG_THRESHOLD) beginDrag(event.clientY);
      if (!active?.dragged) return;
      event.preventDefault();
      updateFloatingRow(event.clientY);
      updateAutoScroll();
    };
    const onPointerUp = (event) => {
      if (active?.handle === handle && active.pointerId === event.pointerId) finish(true, event);
    };
    const onPointerCancel = (event) => {
      if (active?.handle === handle && active.pointerId === event.pointerId) finish(false);
    };
    const onLostCapture = (event) => {
      if (active?.handle === handle && active.pointerId === event.pointerId) finish(false);
    };
    const onContextMenu = (event) => {
      if (active?.handle === handle) event.preventDefault();
    };
    handle.addEventListener("pointerdown", onPointerDown);
    handle.addEventListener("pointermove", onPointerMove);
    handle.addEventListener("pointerup", onPointerUp);
    handle.addEventListener("pointercancel", onPointerCancel);
    handle.addEventListener("lostpointercapture", onLostCapture);
    handle.addEventListener("contextmenu", onContextMenu);
    listeners.push([handle, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostCapture, onContextMenu]);
  }

  return () => {
    cancelActive();
    for (const [handle, down, move, up, cancel, lost, context] of listeners) {
      handle.removeEventListener("pointerdown", down);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", cancel);
      handle.removeEventListener("lostpointercapture", lost);
      handle.removeEventListener("contextmenu", context);
    }
  };
}