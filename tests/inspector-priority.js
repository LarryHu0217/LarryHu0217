// Offline reconstruction of the reported Stoa queue in oss-triage #77.
// Only the PR numbers, short heads and check counts are from the report.
async page => {
  const origin="https://priority.invalid/", repo="stoa-platform/stoa";
  const prefix="https://api.github.com/repos/"+repo+"/";
  const button=name=>page.getByRole("button",{name,exact:true});
  const order=page.getByLabel("Review order",{exact:true});
  const check=(ok,message)=>{ if(!ok) throw Error(message); };
  let mode="", reads=0;
  const slow="01c2f47".padEnd(40,"a"), quick="b0a147c".padEnd(40,"b");
  const mock=async route=>{
    const url=route.request().url().split("?")[0];
    if(url===origin) return route.fulfill({path:"docs/oss-triage/index.html"});
    if(!url.startsWith(prefix)) return route.abort();
    reads++;
    const path=url.slice(prefix.length), [,id,part]=path.split("/");
    const headers={"access-control-allow-origin":"*"};
    const send=json=>route.fulfill({headers,json});
    const n=Number(id), picked=n===3753;
    if(part==="comments") return send(picked ? [{id:12,body:"This PR depends on #3770"}] : []);
    if(part==="reviews") return picked && mode==="partial" ? route.fulfill({headers,status:503}) : send([]);
    if(path.startsWith("pulls/")) return send({
      number:n,title:picked ? "Update installation notes" : "Investigate failed checks",
      state:picked && mode==="closed" ? "closed":"open",draft:picked && mode==="draft",
      requested_teams:[],requested_reviewers:picked ? [{login:"reader"}] : [],
      head:{sha:picked ? (mode==="head" ? "f".repeat(40):quick):slow,ref:"feature-"+n},
      base:{ref:"main"},mergeable:true,mergeable_state:"clean"
    });
    if(part==="status") return send({sha:id,total_count:0,statuses:[]});
    if(part==="check-runs"){
      const fail=id===slow;
      const runs=Array.from({length:fail ? 65 : mode==="missing" ? 0 : 41},(_,i)=>({
        id:i+1,head_sha:id,name:"check-"+i,status:"completed",
        conclusion:fail ? (i<32 ? "success":i<36 ? "failure":i<64 ? "skipped":"neutral"):
          mode==="skipped" ? "skipped":"success"
      }));
      return send({total_count:runs.length,check_runs:runs});
    }
    throw Error(path);
  };
  await page.route("**/*",mock);
  try {
    await page.setViewportSize({width:320,height:760});
    await page.goto(origin);
    check(!await order.count(),"Demo must not offer a pick");
    const scan=async numbers=>{
      await page.locator("#target").fill(numbers.map(n=>"https://github.com/"+repo+"/pull/"+n).join("\n"));
      await button("Inspect").click(); await order.waitFor();
    };
    const verify=async numbers=>{
      const ids=await page.locator(".queue-id").allTextContents();
      check(ids.join("|")===numbers.map(n=>repo+" #"+n).join("|"),"Unexpected order "+ids);
    };
    const pick=()=>order.selectOption({label:repo+" #3753"});
    const share=async()=>{
      await button("Team update").click();
      const area=page.locator("#handoff textarea");
      const values=[await area.inputValue()];
      for(const name of ["Changes","Links only"]) {
        if(await button(name).isVisible()){ await button(name).click(); values.push(await area.inputValue()); }
      }
      await page.keyboard.press("Escape"); return JSON.stringify(values);
    };
    const refresh=async()=>{ await button("Refresh all").click(); await order.waitFor(); };
    await scan([3753,3770]);
    await verify([3770,3753]);
    check((await page.locator(".queue-state").first().innerText()).includes("4 failures"),"Stoa blocker");
    await refresh();
    await button("Check merge order").click();
    await page.locator(".queue-dependency").waitFor();
    const before=await share(), total=reads;
    await pick();
    await verify([3753,3770]);
    const prompt=page.locator(".queue-feedback");
    await prompt.locator("summary").press("Enter");
    const description=await prompt.locator("p").first().innerText();
    check(description.includes("By default, the queue ranked ___ first.") &&
      description.includes("I opened ___ first because ___.") &&
      !/3753|3770|stoa/.test(description),"Manual pick confused with default ranking");
    await prompt.locator("summary").press("Enter");
    check(await page.locator(".queue-dependency").isVisible(),"Lost dependency warning");
    check(await page.getByText("Highest blocker",{exact:true}).isVisible(),"Missing blocker");
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"320px overflow");
    check(before===await share() && total===reads,"Shared output or requests changed");
    await order.focus(); await page.keyboard.press("Tab");
    check(await button("Reset").evaluate(b=>b===document.activeElement),"Reset focus");
    await page.keyboard.press("Enter"); await verify([3770,3753]);
    await pick(); await refresh(); await verify([3753,3770]);
    await page.locator(".queue-row").first().click(); await button("Back to queue").click();
    await verify([3753,3770]);
    await scan([3753,3770,3790]); await verify([3770,3790,3753]);
    await pick(); await verify([3753,3770,3790]);
    for(const state of ["head","partial","closed","draft","missing","skipped"]){
      mode=state; if(state==="skipped") await scan([3753,3770,3790]); else await refresh();
      await verify([3770,3790,3753]);
      check(!await order.inputValue(),"Stale pick "+state);
      if(["partial","closed","draft","missing"].includes(state))
        check(!(await order.innerText()).includes("#3753"),"Ineligible pick "+state);
      mode=""; await refresh(); await pick();
    }
    check(!await page.evaluate(()=>localStorage.length),"Unexpected storage");
    return "PASS Stoa ordering, warnings, reset, ties, keyboard, 320px, shared formats, stale picks";
  } finally { await page.unrouteAll(); }
}
