// Shows src/Page.html with the real scripts and pretend Google services: node test/preview.js [port], default http://localhost:8791
const http = require('http'), fs = require('fs'), path = require('path');
const page = path.join(__dirname, '../src/Page.html'), port = Number(process.argv[2]) || 8791;
const w = require('./world')({ setUp: false });
w.now = Date.now(); w.g.setUp(); w.g.sendTestEmails(); w.mail('相談のお願い / New matter', 'はじめまして。契約書の確認をお願いします。', { from: 'Yamada <yamada@new-client.example>', files: ['契約書.pdf'] });
const stub = `<script>window.google={script:{run:{withSuccessHandler(ok){return{withFailureHandler(bad){return new Proxy({},{get:(_,name)=>async(...args)=>{const r=await(await fetch('/call',{method:'POST',body:JSON.stringify({name,args})})).json();r.error?bad(new Error(r.error)):ok(r.value)}})}}}}}}</script>`;
http.createServer((request, response) => {
  if (request.method !== 'POST') { response.setHeader('content-type', 'text/html; charset=utf-8'); return response.end(fs.readFileSync(page, 'utf8').replace('<script>', stub + '<script>')); }
  let body = ''; request.on('data', x => { body += x; }).on('end', () => {
    const { name, args } = JSON.parse(body); let answer;
    try { w.now = Date.now(); if (!/^web[A-Z]/.test(name)) throw new Error('not allowed'); answer = { value: w.g[name](...args) }; } catch (error) { answer = { error: error.message }; }
    setTimeout(() => response.end(JSON.stringify(answer)), 150);
  });
}).listen(port, '127.0.0.1');
