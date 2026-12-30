// node --test tests/inspector.test.cjs. Offline fixtures include reduced public observations.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const html = readFileSync(join(__dirname, "../docs/oss-triage/index.html"), "utf8");
const script = html.split("<script>")[1].split("</script>")[0];
const api = new Function("fetch", script.split("if (typeof module")[0] + "\nreturn Triage;");

test("inline script matches the page policy", () => {
  const digest = createHash("sha256").update(script).digest("base64");
  assert.ok(html.includes("script-src 'sha256-" + digest + "';"));
});

const sha = "a".repeat(40);
const url = "https://github.com/example/widgets/pull/7";
async function inspect(gate, fields={}, state="success", reviews) {
  const triage = api(async address => {
    const path = new URL(address).pathname;
    if (path.endsWith("/pulls/7")) return Response.json({
      number:7, title:"Demo", head:{sha,ref:"test"},base:{ref:"main"},
      state:"open",mergeable:true,mergeable_state:gate,...fields
    });
    if (path.endsWith("/reviews")) return Response.json(reviews || [
      {id:12,user:{id:2,login:"reviewer"},state:"APPROVED",commit_id:sha}
    ]);
    if (path.endsWith("/check-runs")) return Response.json({total_count:0,check_runs:[]});
    if (path.endsWith("/status")) return Response.json({
      sha,total_count:1,statuses:[{id:1,context:"build",state}]
    });
    throw Error("Unexpected request");
  });
  const item = await triage.read(triage.parse(url),new AbortController().signal);
  assert.deepEqual(item.gaps,[]);
  return item;
}
const T = api(() => { throw Error("Unexpected network access"); });
test("one approved PR with passing CI has distinct clean and blocked results", async () => {
  const a = await inspect("clean"), b = await inspect("blocked");
  assert.deepEqual(a.checks,b.checks);
  assert.deepEqual(a.people,b.people);
  assert.equal(T.priority(a).label,"Verify reviews");
  assert.equal(T.priority(b).label,"Merge blocked");
  assert.doesNotMatch(T.summary(a),/Merge blocked|ready to merge/i);
  assert.match(T.summary(b),/Merge blocked on GitHub/);
  assert.match(T.handoff([{item:b}]),/Merge blocked/);
});
test("conflicts and failures still have priority and preserve the block", async () => {
  for (const [item,label] of [[await inspect("blocked",{mergeable:false}),"Merge conflict"],
                            [await inspect("blocked",{},"failure"),"1 failure"]]) {
    assert.equal(T.priority(item).label,label);
    assert.match(T.handoff([{item}]),/Merge blocked/);
    assert.match(T.summary(item),/Merge blocked/);
  }
});
test("closed or merged PRs never inherit an old block", async () => {
  for (const merged_at of [null,"2026-12-18"]) {
    const item = await inspect("blocked",{state:"closed",merged_at});
    assert.equal(T.priority(item).label,merged_at ? "Merged" : "Closed");
    assert.doesNotMatch(T.summary(item),/Merge blocked/);
  }
});
test("other gates and uncertain conflict status stay distinct", async () => {
  assert.equal(T.priority(await inspect("behind")).label,"Behind target");
  assert.equal(T.priority(await inspect("unstable")).label,"Verify merge state");
  const item = await inspect("blocked",{mergeable:null});
  assert.match(T.summary(item),/Merge status unknown/);
  assert.match(T.summary(item),/Merge blocked/);
  assert.equal(T.priority(await inspect(null,{mergeable:null})).label,"Merge status unknown");
});
test("case-insensitive PR identity, no cross-repo, cross-number or sample comparisons", async () => {
  const compare=T.historyForTab(), item=await inspect("clean");
  assert.equal(compare({...item,sample:true}),null);
  assert.equal(compare(item),null);
  assert.equal(compare({...item,repo:"other/widgets"}),null);
  assert.equal(compare({...item,number:8}),null);
  assert.equal(compare({...item,kind:"issues"}),null);
  assert.deepEqual(compare({...item,repo:"Example/Widgets"}).lines,[]);
  assert.equal(T.historyForTab()(item),null);
});
test("partial reads do not replace the last complete check",async () => {
  const compare=T.historyForTab(), a=await inspect("clean"), b=await inspect("blocked");
  compare(a);
  assert.deepEqual(compare({...b,gaps:["missing"]}),{incomplete:true});
  assert.match(compare(b).lines.join(" "),/unverified → blocked/);
  assert.deepEqual(compare(b).lines,[]);
});
test("same count replacements are detected while order changes are ignored",async () => {
  const compare=T.historyForTab(), a=await inspect("clean");
  a.requested=["@one","@two"];
  compare(a);
  assert.deepEqual(compare({...a,requested:["@two","@one"]}).lines,[]);
  const diff=compare({...a,checks:[{name:"new",state:"Passed"}],requested:["@one","@three"],
    people:[{...a.people[0],name:"another"}]});
  assert.equal(diff.lines.length,3);
  assert.deepEqual(diff.labels,["Checks changed","Review activity"]);
  assert.doesNotMatch(diff.lines.join(" "),/@three|another/);
});
test("evict the oldest of six and distinguish heads with identical short prefixes",async () => {
  const compare=T.historyForTab(), a=await inspect("clean");
  for (let number=1;number<=6;number++) compare({...a,number});
  assert.equal(compare({...a,number:1}),null);
  const next=sha.slice(0,39)+"b";
  assert.ok(compare({...a,number:6,sha:next}).lines[0].includes(next));
});

test("queue labels summarize each signal once and leave priority and sharing unchanged",async () => {
  const compare=T.historyForTab(), a=await inspect("clean");
  a.time="9:15";
  assert.equal(compare(a),null);
  assert.deepEqual(compare(a).labels,[]);
  const b={...a,sha:"b".repeat(40),status:"Draft",checks:[{name:"build",state:"Failed"}],
    requested:["@reader"],people:[],conflict:true,mergeState:"dirty"};
  const diff=compare(b);
  assert.equal(diff.time,"9:15");
  assert.deepEqual(diff.labels,["New commit","PR status changed","Checks changed","Review activity","Merge status changed"]);
  assert.equal(diff.lines.length,7);
  const annotated={...b,comparison:diff};
  assert.deepEqual(T.priority(annotated),T.priority(b));
  assert.equal(T.handoff([{item:annotated}]),T.handoff([{item:b}]));
  assert.equal(T.ordered([{item:a},{item:annotated}])[0].item,annotated);
});

test("a partial first read cannot establish a baseline and a partial refresh cannot advance it",async () => {
  const compare=T.historyForTab(), a=await inspect("clean"), b=await inspect("blocked");
  assert.equal(compare({...a,gaps:["Missing reviews"]}),null);
  assert.equal(compare(a),null);
  assert.deepEqual(compare({...b,gaps:["Missing checks"]}),{incomplete:true});
  assert.deepEqual(compare(b).labels,["Merge status changed"]);
  assert.deepEqual(compare({...b,workflowHold:{}}).labels,["Checks changed"]);
});

test("five unique targets are read serially and duplicates keep the explicit PR route",async () => {
  const refs=["example/widgets#7",url,...[8,9,10,11].map(n=>"example/widgets#"+n)];
  const targets=T.parseMany(refs.join("\n"));
  assert.equal(targets.length,5);
  assert.equal(targets[0].kind,"pull");
  assert.throws(()=>T.parseMany([...refs,"example/widgets#12"].join("\n")),/five/);
  const calls=[];
  let active=0, peak=0;
  const client=api(async address=>{
    peak=Math.max(peak,++active);
    await Promise.resolve();
    active--;
    calls.push(new URL(address).pathname);
    return new Response(null,{status:404});
  });
  const rows=await client.scan(targets,new AbortController().signal);
  assert.equal(peak,1);
  assert.ok(rows.every(r=>r.error && !r.item));
  assert.deepEqual(calls,targets.map(t=>"/repos/"+t.repo+"/"+(t.kind==="pull"?"pulls":"issues")+"/"+t.number));
});

// Reduced public observations, 2026-12-20 UTC. For all four, the signed-in
// merge state was BLOCKED but both anonymous PR reads returned clean.
const observations = [
  ["cli/cli",15349,"6c1c97ccb77f28a4a7c7f7d471dcb2152d5a42f4",14,19,2,true],
  ["cli/cli",15256,"c0dee88ead5231023106e5853c0475af04292196",11,0,1,true],
  ["pytest-dev/pytest",15555,"c15cd416a538aa792caab74bb11f46e0a78914aa",36,0,0,true],
  ["python/cpython",161949,"e6a07f0345b8eecf194119e541a06f082e587e51",63,0,0,false]
];
for (const [repo,number,head,passed,skipped,requested,comment] of observations) {
  test(repo + "#" + number + " cannot verify merge requirements anonymously", async () => {
    const pr = "https://github.com/" + repo + "/pull/" + number;
    const client = api(async address => {
      const path = new URL(address).pathname;
      if (path.endsWith("/pulls/" + number)) return Response.json({
        number, title:"Example", head:{sha:head,ref:"feature"}, base:{ref:"main"},
        state:"open",mergeable:true,mergeable_state:"clean",
        requested_reviewers:Array.from({length:requested},(_,i)=>({login:"user"+i}))
      });
      if (path.endsWith("/reviews")) return Response.json([{
        id:42,user:{id:1,login:"reviewer"},commit_id:head,state:comment?"COMMENTED":"APPROVED"
      }]);
      if (path.endsWith("/check-runs")) return Response.json({
        total_count:passed+skipped,
        check_runs:Array.from({length:passed+skipped},(_,i)=>({
          id:i+1,name:"job "+i,head_sha:head,status:"completed",conclusion:i<passed?"success":"skipped"
        }))
      });
      if (path.endsWith("/status")) return Response.json({sha:head,total_count:0,statuses:[]});
      throw Error("Unexpected request");
    });
    const item = await client.read(client.parse(pr),new AbortController().signal);
    assert.deepEqual(item.gaps,[]);
    assert.equal(item.checks.length,passed+skipped);
    assert.equal(item.mergeBlocked,false);
    assert.equal(client.unverified(item),true);
    for (const text of [client.summary(item),client.handoff([{item}])]) {
      assert.match(text,/Merge requirements unverified/);
      assert.doesNotMatch(text,/Merge blocked|ready to merge/i);
    }
    assert.notEqual(client.priority(item).tone,"good");
    if (comment) assert.equal(client.currentComment(item).url,pr+"#pullrequestreview-42");
    const cmd=client.verifyCommand(item);
    assert.ok(cmd.includes(pr) && cmd.includes(head) && cmd.includes("HEAD_MOVED"));
  });
}

test("no misleading fallback or signed-in command for ineligible inputs",async () => {
  const clean=await inspect("clean");
  for (const fields of [{sample:true},{kind:"issues"},{status:"Closed"},{status:"Merged"},
                        {mergeBlocked:true},{conflict:true}]) {
    const item={...clean,...fields};
    assert.equal(T.unverified(item),false);
    assert.equal(T.verifyCommand(item),null);
    assert.doesNotMatch(T.summary({...item,linked:[]}),/Merge requirements unverified/);
  }
  for (const fields of [{repo:"user/repo;exit"},{repo:"user/.."},{number:-1},
                        {sha:"a".repeat(7)},{sha:sha+";exit"},{number:1.5}])
    assert.equal(T.verifyCommand({...clean,...fields}),null);
  assert.equal(T.verifyCommand({...clean,url:"https://evil.invalid/"}),T.verifyCommand(clean));
});

test("merge order requires explicit directional language in conversation", () => {
  const evidence = (...lines) => T.dependencyEvidence(lines.map((body,i) => ({id:i+1,body})),9);
  const first = "I think this PR must to be merged after merge #9, to update the reference.";
  assert.equal(evidence(first),1);
  assert.equal(evidence(first,"Sounds good regarding #9. Once #9 is merged, I will update `link`."),2);
  assert.equal(evidence(first,"No longer waiting for #9"),null);
  for (const line of ["Related to #9","This PR depends on #99","This PR depends on org/repo#9",
    "No, this PR depends on #9","Does this PR depend on #9?","> This PR depends on #9",
    "`This PR depends on #9`","This PR depends on #9 and #10","No need to be merged after #9"])
    assert.equal(evidence(line),null,line);
});

test("opposing dependencies and incomplete conversations cannot establish an order", async () => {
  const pair = [7,9].map(n=>T.parse("https://github.com/example/widgets/pull/"+n));
  const client = api(async url => new Response(JSON.stringify([
    {id:42,body:"This PR depends on #"+(url.includes("/7/") ? 9 : 7)}
  ])));
  assert.equal(await client.checkPair(pair),null);
  const partial = api(async () => new Response("[]",{headers:{link:'<more>; rel="next"'}}));
  await assert.rejects(partial.checkPair(pair),/incomplete/);
});

test("review turn is tentative and requires a complete, passing PR", async () => {
  const pr = await inspect("clean", {requested_teams:[{slug:"docs"}],requested_reviewers:[]});
  const before = T.summary(pr);
  assert.equal(T.reviewTurn(pr).label,"Likely next: reviewer");
  assert.match(T.reviewTurn(pr).reason,/docs/);
  for (const fields of [{requestsKnown:false},{gaps:["Reviews unavailable"]},{requested:[]}])
    assert.equal(T.reviewTurn({...pr,...fields}).label,"Next person unclear");
  for (const fields of [{sample:true},{status:"Merged"},{status:"Draft"},{kind:"issues"},
      {checks:[]},{checks:[{state:"Failed"}]},{checks:[{state:"Pending"}]},{mergeBlocked:true},
      {conflict:true},{behind:true},{mergeUnknown:true}])
    assert.equal(T.reviewTurn({...pr,...fields}),null);
  assert.equal(T.priority(pr).label,"Review requested");
  assert.equal(T.summary(pr),before);
});

test("review age uses completed units and omits invalid or future submissions", () => {
  const now = Date.parse("2026-12-25T12:00:00Z");
  for (const [seconds, label] of [[0,"just now"],[59,"just now"],[60,"1 minute ago"],
    [3599,"59 minutes ago"],[3600,"1 hour ago"],[86399,"23 hours ago"],
    [86400,"1 day ago"],[172800,"2 days ago"]])
    assert.equal(T.reviewAge(new Date(now - seconds*1000).toISOString(),now),label);
  for (const value of [undefined,null,0,"","yesterday","2026-02-30T12:00:00Z",
    "2026-12-25","2026-12-25T12:00:01Z"])
    assert.equal(T.reviewAge(value,now),"");
});

test("a formal decision and current comment coexist without changing the queue or reports", async () => {
  const user = {id:1, login:"first"};
  const approval = {id:12,user,state:"APPROVED",commit_id:"b".repeat(40),submitted_at:"2026-12-21T10:00:00Z"};
  const comment = {id:13,user,state:"COMMENTED",commit_id:sha,submitted_at:"2026-12-23T10:00:00Z"};
  for (const requested_reviewers of [[],[{login:"second"}]]) {
    const fields = {requested_reviewers,requested_teams:[]};
    const original = await inspect("clean",fields,"success",[approval]);
    for (const rows of [[approval,comment],[comment,approval]]) {
      const item = await inspect("clean",fields,"success",rows);
      assert.equal(item.extraComment,url+"#pullrequestreview-13");
      assert.equal(item.people[0].submittedAt,approval.submitted_at);
      assert.equal(T.reviewTurn(item).label,"Next person unclear");
      assert.deepEqual(item.people,original.people);
      assert.deepEqual(T.priority(item),T.priority(original));
      assert.equal(T.handoff([{item}]),T.handoff([{item:original}]));
      assert.equal(T.summary(item),T.summary(original));
    }
  }
});

test("a timestamp alone cannot change advice, priority, comparisons or shared text", async () => {
  const row = {id:12,user:{id:2,login:"reader"},state:"COMMENTED",commit_id:sha};
  const a = await inspect("clean",{},"success",[row]);
  const b = await inspect("clean",{},"success",[{...row,submitted_at:"2026-12-21T19:51:43Z"}]);
  const compare = T.historyForTab();
  compare(a);
  assert.deepEqual(compare(b).lines,[]);
  assert.deepEqual(T.reviewTurn(b),T.reviewTurn(a));
  assert.deepEqual(T.priority(b),T.priority(a));
  assert.equal(T.summary(b),T.summary(a));
  assert.equal(T.handoff([{item:b}]),T.handoff([{item:a}]));
});

test("local thread snapshots reject incomplete or unrelated briefs and never trust foreign links", () => {
  const item = {...T.parse(url),sha};
  const brief = {url,head:sha,demo:false,unresolved_threads:2,unresolved_thread_ids:["old","new"],
    unresolved_thread_urls:{old:url+"#discussion_r13",new:url+"#discussion_r14"},outdated_thread_ids:["old"]};
  const read = changes => T.threadSnapshot(item,{...brief,...changes});
  assert.deepEqual(read({}),[{outdated:false,url:url+"#discussion_r14"},{outdated:true,url:url+"#discussion_r13"}]);
  for (const changes of [{url:url+"7"},{demo:true},{error:"INCOMPLETE"},{head:"b".repeat(40)},
      {head:sha.slice(0,7)},{unresolved_threads:null},{unresolved_threads:true},{unresolved_threads:0},
      {unresolved_thread_ids:["old","old"]},{outdated_thread_ids:["new","new"]},
      {outdated_thread_ids:["unknown"]},{unresolved_thread_urls:{other:url+"#discussion_r5"}}])
    assert.equal(read(changes),null);
  assert.equal(T.threadSnapshot({...item,sample:true},brief),null);
  assert.equal(T.threadSnapshot({...item,kind:"issues"},brief),null);
  for (const link of ["https://example.org/#discussion_r1",url+"0#discussion_r1",url+"#discussion_r0",
      url+"#discussion_r7?x",url+"#issuecomment-9","javascript:alert(1)",null])
    assert.deepEqual(read({unresolved_thread_urls:{old:link}}),[{outdated:false,url:null},{outdated:true,url:null}]);
  assert.deepEqual(read({unresolved_threads:0,unresolved_thread_ids:[],unresolved_thread_urls:{},outdated_thread_ids:[]}),[]);
});

test("author replies do not create a reviewer or a current review signal", async () => {
  const fields = {user:{id:1,login:"author"},requested_reviewers:[],requested_teams:[]};
  const author = {id:21,user:{id:1,login:"renamed"},state:"COMMENTED",commit_id:sha};
  const reviewer = {id:22,user:{id:2,login:"reviewer",type:"User"},state:"APPROVED",commit_id:sha};
  for (const reply of [author,{...author,user:{login:"Author"}}]) {
    const alone = await inspect("clean",fields,"success",[reply]);
    assert.equal(alone.authorReplied,true);
    assert.deepEqual(alone.people,[]);
    assert.equal(alone.extraComment,null);
    assert.equal(T.currentComment(alone),undefined);
    assert.equal(T.priority(alone).label,"Verify reviews");
    const mixed = await inspect("clean",fields,"success",[reply,reviewer]);
    assert.deepEqual(mixed.people.map(p=>p.name),["@reviewer"]);
    assert.equal(mixed.people[0].state,"Approved");
  }
  const unknown = await inspect("clean",{},"success",[author]);
  assert.equal(unknown.people.length,1);
});

test("an earlier external comment can prompt another look without assigning responsibility", async () => {
  const fields = {user:{id:1,login:"author"},requested_reviewers:[],requested_teams:[]};
  const reviewer = {id:22,user:{id:2,login:"reviewer",type:"User"},state:"COMMENTED",commit_id:"b".repeat(40)};
  const reply = {...reviewer,id:23,user:fields.user};
  const item = await inspect("clean",fields,"success",[reviewer,reply]);
  const turn = T.reviewTurn(item);
  assert.equal(turn.label,"Check for re-review");
  assert.equal(turn.url,url+"#pullrequestreview-22");
  assert.match(turn.reason,/@reviewer commented on an earlier commit/);
  assert.equal(T.priority(item).label,"Verify reviews");
  assert.equal(T.reviewTurn({...item,requested:["@reviewer"]}).label,"Likely next: reviewer");
  for (const change of [{mergeBlocked:true},{gaps:["Reviews unavailable"]},{checks:[{state:"Failed"}]},
    {requestsKnown:false},{mergeState:"unknown"},{status:"Draft"}])
    assert.equal(T.reviewTurn({...item,...change})?.url,undefined);
  for (const rows of [[reply],[{...reviewer,commit_id:sha}],[{...reviewer,commit_id:"bad"}],
    [{...reviewer,user:null}],[{...reviewer,user:{...reviewer.user,type:"Bot"}}],
    [reviewer,{...reviewer,id:24,state:"APPROVED"}],
    [reviewer,{...reviewer,id:24,state:"CHANGES_REQUESTED"}],
    [reviewer,{...reviewer,id:24,user:{...reviewer.user,id:3,login:"second"}}]]) {
    const pr = await inspect("clean",fields,"success",rows);
    assert.equal(T.reviewTurn(pr).url,undefined);
  }
});

test("daily summary requires comparable PRs from a single run and excludes issues", async () => {
  const item = {...await inspect("clean"),checkedAt:Date.UTC(2024,1,1),requestsKnown:true};
  const compare = T.historyForTab();
  const row = {item};
  assert.equal(T.dailySummary([row]),null);
  compare(item);
  item.comparison = compare(item);
  const issue = {item:{...item,kind:"issues",linked:[],number:90}};
  const rows = [row,issue,{target:{kind:"pull"},skipped:true,error:"@private-error"}];
  const before = [T.handoff(rows),T.links(rows)];
  const result = T.dailySummary(rows,true);
  assert.equal(result.unchanged,1);
  assert.match(result.text,/1 of 2 PRs checked in full/);
  assert.match(result.text,/Not checked: 1/);
  assert.doesNotMatch(result.text,/@|#90|private-error/);
  assert.deepEqual([T.handoff(rows),T.links(rows)],before);
  assert.equal(T.dailySummary([row,{...issue,singleRefresh:true}]),null);
  assert.equal(T.dailySummary([{item:{...item,sample:true}}]),null);
  assert.equal(T.dailySummary([{item:{...item,repo:"@unsafe/widgets"}}]),null);
});

test("daily summary reports same-count replacements without raw names or stale deltas", async () => {
  const a={...await inspect("clean"),checkedAt:Date.UTC(2024,1,1),requestsKnown:true};
  const b={...a,checks:[{...a.checks[0],name:"@secret-job"}],
    people:[{...a.people[0],name:"@secret-user"}]};
  const compare=T.historyForTab();
  compare(a);
  b.comparison=compare(b);
  const text=T.dailySummary([{item:b}]).text;
  assert.match(text,/Checks changed/);
  assert.match(text,/Review activity/);
  assert.doesNotMatch(text,/@|secret|Demo|build|reviewer/);
  b.comparison=compare(b);
  assert.doesNotMatch(T.dailySummary([{item:b}]).text,/Checks changed|Review activity/);
});

test("same reviewer posts again on the same commit, even after reload", async () => {
  const fields={requested_reviewers:[],requested_teams:[]};
  const comment=id=>({id,user:{id:2,login:"reader"},state:"COMMENTED",commit_id:sha});
  const first=await inspect("clean",fields,"success",[comment(12)]);
  const next=await inspect("clean",fields,"success",[comment(12),comment(13)]);
  const compare=T.historyForTab();
  assert.equal(compare(first),null);
  assert.deepEqual(compare(next).labels,["Review activity"]);
  assert.deepEqual(compare(next).lines,[]);
  first.checkedAt=next.checkedAt=Date.now();
  const saved=await T.savedSnapshot(first), current=await T.savedSnapshot(next);
  const raw=JSON.stringify([saved]);
  assert.doesNotMatch(raw,/reader|pullrequestreview/);
  assert.deepEqual(T.changes(saved,current).labels,["Review activity"]);
  assert.deepEqual(T.changes(current,current).lines,[]);
  delete saved.reviewIds; delete saved.target;
  assert.deepEqual(T.changes(T.decodeWatch(JSON.stringify([saved]))[0],current).lines,[]);
  assert.throws(()=>T.decodeWatch(JSON.stringify([{...saved,reviewIds:"broken"}])));
});
