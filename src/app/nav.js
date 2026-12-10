// Moving between the few screens: home, and the pages behind the menu.
// Keeps a small stack of visited routes so Back returns where you came from,
// and the phone's own back gesture stays in step with it.
const stack = [];

export function visited(name) {
  if (stack.length > 1 && stack[stack.length - 2] === name) stack.pop();
  else if (stack[stack.length - 1] !== name) stack.push(name);
}

export function go(hash) {
  location.hash = hash;
}

export function back(fallback = '#/now') {
  if (stack.length > 1) history.back();
  else location.replace(fallback);
}
