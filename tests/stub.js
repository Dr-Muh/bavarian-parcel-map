// Demo data + fake GPS for screenshots (loaded before the app).
(function () {
  localStorage.clear();
  const pts = [[48.10482, 11.94131], [48.10561, 11.94512], [48.10342, 11.94633], [48.10233, 11.94301], [48.10301, 11.94152]];
  const parcel = {
    id: 'demo1', name: 'Hinterer Wald', gemarkung: 'Demo', flurstueck: '1234/5', notes: '', color: '#ff3b30',
    points: pts.map(([lat, lng], i) => ({ lat, lng, ...(i === 0 ? { found: true, measured: { lat: lat + 0.00002, lng: lng - 0.00002, spread: 1.8, n: 20 } } : {}) })),
    created: 'x', updated: 'x',
  };
  const second = { ...parcel, id: 'demo2', name: 'Wiese am Bach', color: '#007aff', points: [[48.1010, 11.9480], [48.1018, 11.9502], [48.1004, 11.9510], [48.0998, 11.9488]].map(([lat, lng]) => ({ lat, lng })) };
  localStorage.setItem('grundstueck-atlas.parcels.v1', JSON.stringify([parcel, second]));
  localStorage.setItem('grundstueck-atlas.view.v1', JSON.stringify({ center: [48.1040, 11.9440], zoom: 16 }));
  const fix = { coords: { latitude: 48.10405, longitude: 11.94310, accuracy: 7, heading: null, speed: 0 }, timestamp: Date.now() };
  Object.defineProperty(navigator, 'geolocation', { value: {
    watchPosition(ok) { ok(fix); return 1; }, clearWatch() {}, getCurrentPosition(ok) { ok(fix); },
  } });
})();
