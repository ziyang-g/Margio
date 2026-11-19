import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { getDocument, PDFDataRangeTransport } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const path=process.argv[2]; if(!path) throw Error('Provide the synthetic PDF path');
const dir=await mkdtemp(join(tmpdir(),'margio-range-'));
const client=new Client({name:'range-verification',version:'1.0.0'});
const transport=new StdioClientTransport({command:process.execPath,args:[new URL('../plugins/codex-reader/dist/server.mjs',import.meta.url).pathname],env:{...process.env,CODEX_READER_DATA_DIR:dir}});
try {
 await client.connect(transport);
 async function call(name,args){const result=await client.callTool({name,arguments:args});if(result.isError)throw Error(JSON.stringify(result.content));return result.structuredContent}
 const size=(await stat(path)).size, upload=await call('reader_import_begin',{name:'test.pdf',format:'pdf',size}); let offset=0, chunks=0;
 for await(const part of createReadStream(path,{highWaterMark:upload.chunkSize})){await call('reader_import_chunk',{id:upload.id,offset,data:part.toString('base64')});offset+=part.length;chunks++}
 const book=(await call('reader_import_finish',{id:upload.id})).book; let fetched=0,calls=0;
 async function read(begin,end){let pos=begin,parts=[]; while(pos<end){const result=await call('reader_book_chunk',{id:book.id,offset:pos});const part=Buffer.from(result.data,'base64').subarray(0,end-pos);if(!part.length)throw Error('empty');parts.push(part);pos+=part.length;fetched+=part.length;calls++}return new Uint8Array(Buffer.concat(parts))}
 const first=await read(0,Math.min(size,upload.chunkSize)); const range=new PDFDataRangeTransport(size,first);
 range.requestDataRange=(begin,end)=>read(begin,end).then(data=>range.onDataRange(begin,data)).catch(err=>{console.error(err);process.exitCode=1});
 const task=getDocument({range,rangeChunkSize:upload.chunkSize,disableAutoFetch:true,disableStream:true,useSystemFonts:true,isEvalSupported:false});
 const pdf=await task.promise; assert.equal(pdf.numPages,2); const page=await pdf.getPage(1); const text=await page.getTextContent(); assert.ok(text.items.some(x=>x.str.includes('First page'))); assert.ok(fetched<size/2); await task.destroy();
 await call('reader_set_current',{id:book.id}); assert.equal((await call('reader_library_list',{})).activeBookId,book.id);
 console.log(`PASS · imported ${size} bytes in ${chunks} chunks; opened page using ${calls} requests / ${fetched} bytes; restored active book`);
} finally { await client.close(); await rm(dir,{recursive:true,force:true}); }
