import {readFile, writeFile} from 'node:fs/promises';
import {createServer} from 'vite';
import {createElement} from 'react';
import {renderToString} from 'react-dom/server';

// Use the same component and menu data that diners see after JavaScript loads.
const vite = await createServer({optimizeDeps:{noDiscovery:true,include:[]}, server:{middlewareMode:true, hmr:false}, appType:'custom'});
try {
  const {default: Breakfast} = await vite.ssrLoadModule('/src/Escape.jsx');
  const content = renderToString(createElement('main', {className:'escape-shell'}, createElement(Breakfast)));
  const output = new URL('./dist/index.html', import.meta.url);
  const html = await readFile(output, 'utf8');
  const root = '<div id="root"></div>';
  if (!html.includes(root)) throw new Error('Missing landing page mount point');
  await writeFile(output, html.replace(root, () => '<div id="root">'+content+'</div>'));
} finally {
  await vite.close();
}
