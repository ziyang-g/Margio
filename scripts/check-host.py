"""Exercise the MCP App protocol without sending anything to a real chat."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

panel = Path(__file__).resolve().parents[1] / 'plugins/codex-reader/dist/reader.html'
with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page()
    page.set_default_timeout(8500)
    page.on('pageerror',lambda error: print('ERROR',error))
    page.set_content('<iframe width="360" height="760"></iframe>')
    page.evaluate("""html=>{
      window.messages=[];
      window.running=true;
      const bytes=btoa("const x = 42;\\n\\nPrivate second paragraph.");
      const book={id:'a'.repeat(64),lastReadAt:1,progress:0,name:'Example.txt',format:'txt',size:atob(bytes).length};
      addEventListener('message',event=>{
        const {id,method,params}=event.data;
        if(id==null) return;
        let result={};
        if(method==='ui/initialize') result={protocolVersion:params.protocolVersion,
          hostInfo:{name:'Test host',version:'1.0.0'},hostCapabilities:{serverTools:{},message:{text:{}}},
          hostContext:{locale:'zh-CN',theme:'light'}};
        if(method==='tools/call') {
          const data={reader_library_list:{books:[book],preferences:{}},reader_marks:{marks:[]},
            reader_task:{available:true,at:running?1:Date.now(),running},reader_book_chunk:{data:bytes}};
          result={content:[],structuredContent:data[params.name]||{}};
        }
        if(method==='ui/message') messages.push(params);
        event.source.postMessage({jsonrpc:'2.0',id,result},'*');
      });
      document.querySelector('iframe').srcdoc=html;
    }""",panel.read_text())
    frame=page.frame_locator('iframe')
    frame.locator('#task-read').click()
    frame.locator('#reading-tools').wait_for()
    frame.locator('#book-content p').first.evaluate("""node=>{
        const range=new Range();range.selectNodeContents(node);
        const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
        node.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
    }""")
    frame.locator('#ask-open').click()
    frame.locator('#ask-kind').select_option('project')
    frame.locator('#note-body').fill('Which module?')
    assert page.evaluate('messages.length')==0
    frame.locator('#editor-submit').click()
    expect(frame.locator('#editor')).not_to_be_visible()
    messages=page.evaluate('messages')
    assert len(messages)==1 and messages[0]['role']=='user'
    question=messages[0]['content'][0]['text']
    assert 'x = 42' in question and 'Which module?' in question and '当前项目' in question and 'Private' not in question
    page.evaluate('running=false')
    expect(frame.locator('#task-notice')).to_contain_text('本轮已结束',timeout=7500)
    print('PASS · MCP App initialization, task resume/stop notice, explicit send and excerpt isolation')
    browser.close()
