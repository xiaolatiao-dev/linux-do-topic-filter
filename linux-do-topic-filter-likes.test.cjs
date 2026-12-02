const assert = require('node:assert/strict');
const api = require('./linux-do-topic-filter.user.js');
const config = extra => ({...api.defaults, ...extra});
const topic = {title:'AI 教程',tags:[],author:'alice',level:0,replies:10,opLikes:5,totalLikes:20};
const topicMatch = (extra, item=topic) => {const c=config(extra);return api.matches(item,c,api.prepare(c));};
assert(topicMatch({opLikesMin:'5',opLikesMax:'5',totalLikesMin:'20',totalLikesMax:'20'}));
assert(!topicMatch({opLikesMin:'6'}));
assert(!topicMatch({opLikesMax:'4'}));
assert(!topicMatch({totalLikesMin:'21'}));
assert(!topicMatch({totalLikesMax:'19'}));
assert(!topicMatch({opLikesMin:'5',totalLikesMax:'19'}));
assert(topicMatch({opLikesMax:'0',totalLikesMax:'0'},{...topic,opLikes:0,totalLikes:0}));
assert(topicMatch({opLikesMin:'100',totalLikesMin:'100'},{...topic,opLikes:null,totalLikes:undefined}));
assert(!topicMatch({titleOut:'AI',opLikesMin:'1'}));
assert(topicMatch({enabled:false,opLikesMin:'100'}));
for(const [min,max] of [['opLikesMin','opLikesMax'],['totalLikesMin','totalLikesMax'],['charsMin','charsMax'],['postLikesMin','postLikesMax']]){
  for(const value of ['-1','1.5','abc','9007199254740992']) assert.throws(()=>api.prepare(config({[min]:value})));
  assert.throws(()=>api.prepare(config({[min]:'3',[max]:'2'})),/下限不能大于上限/);
}
for(const number of [1,2]){
  const post={number,username:'alice',content:'甲😀乙',likes:3};
  const match=(extra,p=post)=>{const c=config(extra);return api.matchesPost(p,c,api.prepare(c));};
  assert(match({contentIn:'甲\n不匹配',charsMin:'3',charsMax:'3',postLikesMin:'3',postLikesMax:'3'}));
  assert(!match({contentIn:'不存在'}));
  assert(!match({contentIn:'甲',contentOut:'😀'}));
  assert(!match({charsMin:'4'}));
  assert(!match({charsMax:'2'}));
  assert(!match({postLikesMin:'4'}));
  assert(!match({postLikesMax:'2'}));
  assert(match({postLikesMax:'0'},{...post,likes:0}));
  assert(match({postLikesMin:'9'},{...post,likes:null}));
  assert(match({titleOut:'.*',opLikesMin:'999'}));
  assert(match({replyOut:'alice'}) === (number === 1));
  assert(match({enabled:false,contentOut:'.*',postLikesMin:'999'}));
}
let changes=0;const cache=api.createLikeCache(()=>changes++);
cache.preload(JSON.stringify({topic_list:JSON.stringify({topic_list:{topics:[{id:1,op_like_count:0,like_count:9}]}}),topic:JSON.stringify({post_stream:{posts:[{id:11,post_number:1,actions_summary:[{id:2,count:4},{id:3,count:99}]},{id:12,post_number:2,actions_summary:[]}]}})}));
assert.deepEqual(cache.topics.get('1'),{opLikes:0,totalLikes:9});
assert.equal(cache.posts.get('11'),4);assert.equal(cache.posts.get('12'),0);
cache.ingest({topic_list:{topics:[{id:1,op_like_count:2,like_count:11}]}});
assert.equal(cache.topics.get('1').opLikes,2);
cache.ingest({id:11,post_number:1,actions_summary:[{id:2,count:0}]});
assert.equal(cache.posts.get('11'),0);
assert.equal(api.postLikeCount({actions_summary:[{id:2,can_act:true}]}),0);
assert.equal(api.postLikeCount({reaction_users_count:99}),null);
assert.equal(api.postLikeCount({like_count:7,actions_summary:[{id:2,count:8}]}),7);
assert.equal(api.postLikeCount({actions_summary:[{id:2,count:-1}]}),null);
const unchanged=changes;cache.preload('{invalid');cache.ingest({unrelated:true});assert.equal(changes,unchanged);

(async()=>{
  const results=[];let requested=0;
  const response={ok:true,url:'https://linux.do/latest.json',clone(){return {json:async()=>({topic_list:{topics:[]}})}}};
  const originalPromise=Promise.resolve(response);
  class XHR extends EventTarget {send(){this.sent=true;return 'original return';}}
  const page={location:{href:'https://linux.do/',origin:'https://linux.do'},fetch(){requested++;return originalPromise;},XMLHttpRequest:XHR};
  api.observeResponses(page,data=>results.push(data));
  assert.equal(requested,0);
  assert.equal(page.fetch('/latest.json'),originalPromise);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(results.length,1);assert.equal(requested,1);
  const xhr=new page.XMLHttpRequest();xhr.status=200;xhr.responseType='';xhr.responseURL='https://linux.do/t/1.json';xhr.responseText='{"post_stream":{"posts":[]}}';
  assert.equal(xhr.send(),'original return');xhr.dispatchEvent(new Event('load'));assert.equal(results.length,2);
  xhr.responseURL='https://elsewhere.test/latest.json';xhr.send();xhr.dispatchEvent(new Event('load'));assert.equal(results.length,2);
  xhr.responseURL='https://linux.do/t/1.json';xhr.status=500;xhr.send();xhr.dispatchEvent(new Event('load'));assert.equal(results.length,2);
  xhr.status=200;xhr.responseText='not json';xhr.send();xhr.dispatchEvent(new Event('load'));assert.equal(results.length,2);
  console.log('PASS: topic/post range boundaries, first-post content filtering, Unicode counts, old rules, preloads, cache refresh, zero/missing values, fetch/XHR pass-through and no added requests');
})().catch(error=>{console.error(error);process.exitCode=1;});
