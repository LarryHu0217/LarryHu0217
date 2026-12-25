// Local browser fixture for author replies and earlier review comments.
async page => {
  const origin = "https://inspector.invalid/", url = "https://github.com/example/widgets/pull/7";
  const sha = "a".repeat(40), earlier = "b".repeat(40);
  const author = {login:"author",id:1,type:"User"}, person = {login:"reader",id:2,type:"User"};
  const reply = {user:author,id:21,state:"COMMENTED",commit_id:earlier};
  const comment = {user:person,id:22,state:"COMMENTED",commit_id:earlier};
  let reviews = [comment,reply], calls = 0;
  const expect = (value,message) => { if (!value) throw Error(message); };
  const mock = route => {
    const address = route.request().url();
    if (address === origin) return route.fulfill({path:"docs/oss-triage/index.html",contentType:"text/html"});
    const prefix = "https://api.github.com/repos/example/widgets/";
    if (!address.startsWith(prefix) || route.request().method() !== "GET") return route.abort();
    calls++;
    const data = {
      "pulls/7":{number:7,title:"Check author replies",user:author,state:"open",head:{sha,ref:"topic"},
        base:{ref:"main"},mergeable:true,mergeable_state:"clean",requested_reviewers:[],requested_teams:[]},
      "pulls/7/reviews":reviews,
      ["commits/"+sha+"/check-runs"]:{total_count:0,check_runs:[]},
      ["commits/"+sha+"/status"]:{sha,total_count:1,statuses:[{id:1,context:"test",state:"success"}]}
    }[address.slice(prefix.length).split("?")[0]];
    if (!data) return route.abort();
    return route.fulfill({json:data,headers:{"access-control-allow-origin":"*"}});
  };
  await page.route("**/*",mock);
  try {
    await page.goto(origin);
    await page.locator("#target").fill(url);
    await page.getByRole("button",{name:"Inspect",exact:true}).click();
    const link = page.getByRole("link",{name:"Open earlier review"});
    expect(await link.getAttribute("href") === url+"#pullrequestreview-22","Wrong reviewer link");
    expect(await page.locator("aside li.step a").first().getAttribute("href") === url,"Primary link changed");
    for (const width of [1280,375,320]) {
      await page.setViewportSize({width,height:900});
      expect(await link.evaluate(a=>a.getBoundingClientRect().right <= innerWidth),"Review link clipped");
    }
    const tab = page.locator('.tab[data-tab="people"]');
    await tab.click();
    const rows = page.locator("#list-body .row");
    expect(await rows.count() === 1 && (await rows.innerText()).includes("@reader"),"Author counted");
    reviews = [reply];
    await page.getByRole("button",{name:"Refresh results",exact:true}).click();
    await page.locator("aside").getByText(/Next person unclear/).first().waitFor();
    await tab.click();
    expect((await page.locator("#list-body").innerText()).includes("Only the PR author"),"Author-only state");
    expect(await link.count() === 0 && await rows.count() === 0,"Stale review after refresh");
    expect(calls === 10,"Request count changed");
    return "PASS author replies, earlier review link, refresh and narrow layout";
  } finally {
    await page.unroute("**/*",mock);
  }
}
