// Local Playwright fixtures only. Run from the Pages repository root.
async page => {
  const origin="https://daily.invalid/", prefix="https://api.github.com/repos/example/widgets/";
  const pr="https://github.com/example/widgets/pull/", key="oss-triage.watch.v1";
  const btn=name=>page.getByRole("button",{name,exact:true});
  const check=(ok,msg)=>{ if(!ok) throw Error(msg); };
  const preview=page.locator("#handoff textarea"), changes=btn("Changes");
  let calls=0, phase=0;
  const unexpected=[];
  await page.route("**/*",route=>{
    const url=route.request().url().split("?")[0];
    if(url===origin) return route.fulfill({path:"docs/oss-triage/index.html"});
    if(!url.startsWith(prefix) || route.request().method()!=="GET"){
      unexpected.push(url); return route.abort();
    }
    calls++;
    const headers={"access-control-allow-origin":"*"}, path=url.slice(prefix.length);
    const n=Number(path.split("/")[1]);
    if(phase===1 && n===5) return route.fulfill({headers,status:429});
    if(phase===1 && path==="pulls/4/reviews") return route.fulfill({headers,status:503});
    const sha=(phase && n===1 ? "b":"a").repeat(40);
    let json;
    if(/^pulls\/\d+$/.test(path)) json={number:n,state:"open",head:{sha,ref:"private-branch"},
      base:{ref:"main"},title:"@private-title",mergeable:true,mergeable_state:"clean",
      requested_teams:[],requested_reviewers:[{login:"private-reviewer"}]};
    else if(path.endsWith("/reviews")) json=[];
    else if(path.endsWith("/check-runs")) json={total_count:0,check_runs:[]};
    else if(path.endsWith("/status")) json={sha:path.split("/")[1],total_count:1,
      statuses:[{id:1,context:"private-job",state:!phase && path.includes("commits/a") ? "failure":"success"}]};
    else { unexpected.push(path); return route.abort(); }
    return route.fulfill({headers,json});
  });
  try {
    await page.setViewportSize({width:320,height:740});
    await page.goto(origin);
    const inspect=async numbers=>{
      await page.locator("#target").fill(numbers.map(n=>pr+n).join("\n"));
      await btn("Inspect").click();
    };
    for(const n of [1,2]){
      phase=n===1 ? 0 : 2;
      await inspect([n]);
      await btn("Save PR on this device").click();
      await btn("Remove from watchlist").waitFor();
    }
    await page.evaluate(k=>{
      const rows=JSON.parse(localStorage.getItem(k));
      for(const row of rows) row.at=Date.UTC(2024,0,row.url.endsWith("/1")?10:20,12);
      localStorage.setItem(k,JSON.stringify(rows));
    },key);
    await page.reload();
    phase=1; calls=0;
    await inspect([1,2,3,4,5]);
    await btn("Team update").click();
    check(calls===21,"Unexpected scan count "+calls);
    const summary=await preview.inputValue();
    await btn("Links only").click();
    check(await preview.inputValue()===[1,2,3,4].map(n=>pr+n).join("\n"),"Links");
    await changes.focus(); await page.keyboard.press("Enter");
    const text=await preview.inputValue();
    for(const part of ["3 of 5","Changed (1)","New commit","1 failed → 1 passed","Now: Review requested",
      "First check (1)","widgets#3","Incomplete (1)","Reviews unavailable","Unavailable (1)",
      "Rate limited: 1","1 unchanged","Merge requirements unverified"])
      check(text.includes(part),part+" missing in "+text);
    check(!/private|@|#5|#2/.test(text),"Private data, unverified or collapsed row");
    await page.getByLabel("Include unchanged PRs").check();
    const expanded=await preview.inputValue();
    check(/#1 · Since Jan 10, 2024.*(?:GMT|UTC|[A-Z]{3})/.test(expanded) &&
      /#2 · Since Jan 20, 2024/.test(expanded),"Per-PR dates "+expanded);
    check(await page.locator("#handoff").evaluate(d=>d.scrollWidth<=d.clientWidth),"Dialog overflow");
    check(await page.evaluate(()=>!localStorage.getItem("summary") && localStorage.length===1),"Unexpected storage");
    await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,
      value:{writeText:async t=>{window.copied=t;if(window.deny) throw Error();}}}));
    await btn("Copy changes").click();
    check(await page.evaluate(()=>window.copied)===expanded,"Copy mismatch");
    await page.evaluate(()=>{window.deny=true;});
    await btn("Copy changes").click();
    check(await preview.evaluate(a=>a.selectionStart===0 && a.selectionEnd===a.value.length &&
      document.activeElement===a),"Manual copy");
    await btn("Summary").click();
    check(await preview.inputValue()===summary && calls===21,"Changed summary or extra requests");
    await page.keyboard.press("Escape");
    phase=2;
    await btn("Refresh all").click();
    await btn("Team update").click(); await changes.click();
    const fresh=await preview.inputValue();
    check(fresh.includes("3 unchanged") && fresh.includes("First check (2)") &&
      !/New commit|Rate limited|failed/.test(fresh),"Stale changes "+fresh);
    await page.keyboard.press("Escape");
    await page.locator(".queue-row").first().click();
    await btn("Refresh results").click(); await btn("Back to queue").click();
    await btn("Team update").click();
    check(await changes.isHidden(),"Mixed scan");
    check(!unexpected.length,"Unexpected requests "+unexpected);
    return "PASS saved dates, five mixed PRs, privacy, clipboard, keyboard, 320px, refresh isolation";
  } finally { await page.unrouteAll(); }
}
