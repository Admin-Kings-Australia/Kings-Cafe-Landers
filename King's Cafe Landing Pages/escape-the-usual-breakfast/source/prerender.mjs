import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {createServer} from 'vite';
import {createElement} from 'react';
import {renderToString} from 'react-dom/server';

// Use the same component and menu data that diners see after JavaScript loads.
const vite = await createServer({optimizeDeps:{noDiscovery:true,include:[]}, server:{middlewareMode:true, hmr:false}, appType:'custom'});
try {
  const {default: Breakfast} = await vite.ssrLoadModule('/src/Escape.jsx');
  const dist=new URL('./dist/', import.meta.url);
  const home=await readFile(new URL('index.html',dist),'utf8');
  const root='<div id="root"></div>';
  if (!home.includes(root)) throw new Error('Missing landing page mount point');
  await mkdir(new URL('free-coffee/',dist),{recursive:true});
  for (const showOffer of [false,true]) {
    const content=renderToString(createElement('main',{className:'escape-shell'},createElement(Breakfast,{showOffer})));
    let page=home;
    if (showOffer) {
      const title='Free Coffee With Every Breakfast Order | KINGS Café';
      const description='Order a breakfast dish at KINGS Café in Labrador and enjoy a free medium coffee. See offer dates and inclusions, explore the menu and request a table.';
      page=page.replace(/<title>.*?<\/title>/,'<title>'+title+'</title>')
        .replace(/(<meta property="og:title" content=")[^"]+/, '$1'+title)
        .replace(/(<meta (?:name="description"|property="og:description") content=")[^"]+/g,'$1'+description)
        .replace(/(<link rel="canonical" href="|<meta property="og:url" content=")https:\/\/kingscafe.com.au\/"/g,'$1https://kingscafe.com.au/free-coffee/"')
        .replace('</head>','<meta name="robots" content="noindex,follow">\n</head>');
    }
    const output=new URL(showOffer?'free-coffee/index.html':'index.html',dist);
    await writeFile(output,page.replace(root,()=>'<div id="root">'+content+'</div>'));
  }
} finally {
  await vite.close();
}
