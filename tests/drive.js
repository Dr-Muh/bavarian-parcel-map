// Opens a view for screenshots, synchronously after the app module ran.
const view = new URLSearchParams(location.search).get('view') || 'map';
const click = (id) => document.getElementById(id).click();
if (view === 'list') click('nav-parcels');
if (view === 'detail') { click('nav-parcels'); document.querySelector('li[data-id="demo1"]').click(); }
if (view === 'finder') { click('nav-parcels'); document.querySelector('li[data-id="demo1"]').click(); document.querySelector('#d-corners li[data-i="1"]').click(); }
if (view === 'walk') { click('nav-parcels'); document.querySelector('li[data-id="demo1"]').click(); click('d-walk'); }
if (view === 'draw') { click('nav-new'); document.querySelector('#draw-actions .btn').click(); }
if (view === 'menu') click('nav-menu');
if (view === 'edit') { click('nav-parcels'); document.querySelector('li[data-id="demo1"]').click(); click('d-edit'); document.querySelectorAll('.vtx')[2]?.parentElement.click(); }
if (view === 'probe') window.atlas.map.fire('contextmenu', { latlng: window.atlas.map.getCenter() });
