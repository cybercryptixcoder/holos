// The service worker normally answers POST /share-target (Android share sheet) on the device.
// This only runs if the service worker wasn't ready yet; nothing shared is sent or stored here.
export function onRequestPost() {
  return new Response(null, { status: 303, headers: { location: '/#/now?share=retry' } });
}

export function onRequestGet() {
  return new Response(null, { status: 302, headers: { location: '/' } });
}
