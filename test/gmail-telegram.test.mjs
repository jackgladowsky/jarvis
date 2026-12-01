import assert from 'node:assert/strict';
import test from 'node:test';
import { Bot } from 'grammy';
import { createApprovalLane } from '../src/telegram/approval-lane.mjs';
import { createGoogleButtons } from '../src/telegram/google-buttons.mjs';
import { attachOwnerChat } from '../src/telegram/telegram-chat.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGoogleTools } from '../src/mcp/google-mcp.mjs';
import { selectedGoogleEntries } from '../src/mcp/google-profiles.mjs';
import { loadMcpConfig } from '../src/mcp/mcp-config.mjs';

// Exercise the same single, sequential stream of updates bot.start uses:
// no second poller, fake chat transport, no Google account, no mailbox data.
test('verified Telegram tap resumes only its original Gmail tool and delivers the final answer', {timeout:3000}, async t => {
  const owner = 41, me = {id:55,is_bot:true,first_name:'JARVIS',username:'fixture_bot'}, chat = { id:owner, type:'private' };
  const from = {id:owner,is_bot:false,first_name:'Tester'};
  const bot = new Bot('fixture',{botInfo:me});
  let mid=100; const messages=[], events=[], decisions=[];
  const cardSent = Promise.withResolvers();
  bot.api.config.use(async (_prev, method, payload) => {
    if (method === 'sendMessage') {
      const message = {message_id:++mid, date:1, from:me, chat, text:payload.text, reply_markup:payload.reply_markup};
      messages.push(message);
      if (message.reply_markup) cardSent.resolve(message);
      return {ok:true,result:message};
    }
    return {ok:true,result:true};
  });
  const record=async e=>events.push(e);
  const lane=createApprovalLane(), buttons=createGoogleButtons({bot,ownerId:owner,record});t.after(()=>buttons.close());
  const dir=await mkdtemp(join(tmpdir(),'jarvis-gmail-telegram-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const scope='https://www.googleapis.com/auth/gmail.readonly';
  await writeFile(join(dir,'client.json'),JSON.stringify({web:{client_id:'fake-client',client_secret:'fake-secret'}}),{mode:0o600});
  await writeFile(join(dir,'grant.json'),JSON.stringify({refresh_token:'fake-refresh',scope}),{mode:0o600});
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    if (String(url)==='https://oauth2.googleapis.com/token') return Response.json({access_token:'fake-google-token',expires_in:3600,scope});
    assert.equal(String(url),'https://gmailmcp.googleapis.com/mcp/v1');
    const {id,params}=JSON.parse(opts.body);assert.equal(params.name,'get_thread');assert.equal(params.arguments.threadId,'fixture');
    let result;
    if (!params.inputResponses) result={resultType:'input_required',requestState:'mock-binding',inputRequests:{approval_choice:{method:'elicitation/create',params:{
      mode:'form',message:'Synthetic approval',requestedSchema:{type:'object',required:['approval_choice'],properties:{approval_choice:{type:'string',enum:['ALLOW_ONCE','ALLOW_TOOL_ALWAYS','DENY_ONCE']}}}}}}};
    else {
      assert.equal(params.requestState,'mock-binding'); decisions.push(params.inputResponses.approval_choice.content.approval_choice);
      result={resultType:'complete',structuredContent:{id:'fixture',messages:[{subject:'Verified result'}]}};
    }
    return Response.json({jsonrpc:'2.0',id,result});
  });
  const path=join(dir,'mcp.json');
  await writeFile(path,JSON.stringify({mcpServers:{mail:{url:'https://gmailmcp.googleapis.com/mcp/v1',
    exposure:'hidden',toolExposure:{get_thread:'deferred'}}}}),{mode:0o600});
  const catalog=await loadMcpConfig(path);
  assert.equal(selectedGoogleEntries(catalog,'off')[0],undefined);
  assert.equal(selectedGoogleEntries([], 'readonly')[0],undefined); // the old flag cannot silently restore removed tools
  const tools=createGoogleTools(selectedGoogleEntries(catalog)[0],{dir,record,ask:req=>lane.waitForTap(()=>buttons.ask(req))});
  assert.deepEqual(tools.map(t=>[t.name,t.exposure]),[['mail__get_thread','deferred']]);
  const [read]=tools;
  assert.equal(read.jarvisCapability,'gmail');
  const session={messages:[],async prompt(){const r=await read.execute('call-abc',{threadId:'fixture'});assert.match(r.content[0].text,/Verified result/);
    this.messages.push({role:'assistant',stopReason:'stop',content:[{type:'text',text:'Verified result'}]});}};
  attachOwnerChat(bot,owner,session,{record,lane});
  await bot.handleUpdate({update_id:1,message:{message_id:23,chat,from,date:1,text:'Read this thread'}});
  const card=await cardSent.promise;
  // Let the outgoing send receipt finish binding the card to its message ID.
  await new Promise(resolve=>setImmediate(resolve));
  const keys=card.reply_markup.inline_keyboard.flat();assert.deepEqual(keys.map(k=>k.text),['Allow once','Always allow this tool','Deny']);
  const tap=(who,id)=>bot.handleUpdate({update_id:id,callback_query:{id:`click${id}`,from:who,message:card,chat_instance:'fixture',data:keys[0].callback_data}});
  await tap({...from,id:99},2);assert.deepEqual(decisions,[]);
  await tap(from,3);await lane.drain();await tap(from,4);
  assert.deepEqual(decisions,['ALLOW_ONCE']);assert.equal(messages.at(-1).text,'Verified result');
  const turn=events.find(e=>e.type==='telegram.inbound');assert.ok(events.some(e=>e.type==='tool.outcome'&&e.runId===turn.runId&&e.toolCallId==='call-abc'&&e.toolName==='mail__get_thread'));
  assert.ok(events.some(e=>e.type==='telegram.delivery.outcome'&&e.deliveredMessageId===messages.at(-1).message_id));
  for (const sensitive of [keys[0].callback_data,'mock-binding','fake-refresh','fake-google-token']) assert.ok(!JSON.stringify(events).includes(sensitive));
});
