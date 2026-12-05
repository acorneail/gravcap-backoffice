import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("every previous back-office destination is still in the nav", () => {
  for (const route of ["dashboard", "uploads", "costs", "pours", "variance", "staff", "requests", "hr", "drinks", "xero", "settings"]) {
    assert.match(html, new RegExp(`data-route="${route}"`));
  }
  for (const href of [
    "/pos.html#tools", "/events.html", "/community-events.html", "/weekly-digest", "/reservations.html",
    "/recipes.html", "/cook-recipes.html", "/prep-recipes.html", "/stations.html", "/preview", "/tv-switcher",
    "/music", "/scenes", "/tv-ticker.html", "/card-night.html", "/guest-hub.html",
    "/trivia-night.html", "/trivia-questions.html", "/advertiser-inquiries.html", "/website-signups.html",
    "/safety-training.html#dashboard",
    "/manuals/Gravcap-owner.pdf", "/manuals/Gravcap-managers.pdf", "/manuals/Gravcap-server.pdf",
    "/manuals/Gravcap-bartender.pdf", "/manuals/Gravcap-brewer.pdf", "/manuals/Gravcap-cook.pdf",
    "/competition.html", "/website-editor.html", "/automations.html"
  ]) {
    assert.ok(html.includes(`href="${href}"`), href);
  }
  assert.match(html, /data-owner-only/);
  assert.match(html, /data-manual="owner"/);
  assert.match(html, /data-recipe-link/);
  assert.match(html, /data-cook-link/);
  assert.match(html, /data-pending-badge/);
  assert.match(html, /data-hr-badge/);
  assert.match(html, /data-adv-badge/);
  assert.match(html, /data-ws-badge/);
});

test("nav categories are collapsible submenus that start closed", () => {
  assert.match(html, /class="snav-group-toggle"/);
  assert.match(html, /class="more-group-toggle"/);
  assert.equal([...html.matchAll(/aria-expanded="false"/g)].length > 8, true);
  assert.doesNotMatch(html, /aria-expanded="true"/);
  assert.match(html, /aria-controls="snav-panel-staff"/);
  assert.match(html, /id="snav-panel-staff"[^>]*hidden/);
});

test("items live in the new job groups, with no leftover catch-all buckets", () => {
  const service = html.slice(html.indexOf('data-nav-group="service">'), html.indexOf('data-nav-group="events">'));
  assert.match(service, /Server Ordering/);
  assert.match(service, /Guest hub/);
  assert.match(service, /Stations &amp; tasks/);
  assert.match(service, /Preview station screens/);
  assert.doesNotMatch(service, /Events &amp; Tickets/);
  assert.doesNotMatch(service, /Pour Analysis/);

  const events = html.slice(html.indexOf('data-nav-group="events">'), html.indexOf('data-nav-group="tvs">'));
  assert.match(events, /Events &amp; Tickets/);
  assert.match(events, /Recurring Events/);
  assert.match(events, /Weekly digest/);
  assert.match(events, /Party Rooms/);
  assert.match(events, />Competition</);
  assert.doesNotMatch(events, /TV switcher/);

  const tvs = html.slice(html.indexOf('data-nav-group="tvs">'), html.indexOf('data-nav-group="kitchen">'));
  assert.match(tvs, /TV switcher/);
  assert.match(tvs, /Card Night/);
  assert.match(tvs, /Trivia night/);
  assert.match(tvs, /Music catalog/);
  assert.doesNotMatch(tvs, /Guest hub/);
  assert.doesNotMatch(tvs, /Advertiser inquiries/);
  assert.doesNotMatch(tvs, /Live TV screens/);

  const kitchen = html.slice(html.indexOf('data-nav-group="kitchen">'), html.indexOf('data-nav-group="staff">'));
  assert.match(kitchen, /Cook Recipes/);
  assert.match(kitchen, /Recipe Books/);
  assert.doesNotMatch(kitchen, /TV switcher/);
  assert.doesNotMatch(kitchen, /Preview station screens/);

  const staff = html.slice(html.indexOf('data-nav-group="staff">'), html.indexOf('data-nav-group="inventory">'));
  assert.match(staff, /Staff &amp; Schedules/);
  assert.match(staff, /HR Documents/);
  assert.doesNotMatch(staff, /Server Ordering/);
  assert.doesNotMatch(staff, /Events &amp; Tickets/);

  const business = html.slice(html.indexOf('data-nav-group="business">'), html.indexOf('data-nav-group="manuals">'));
  assert.match(business, />Settings</);
  assert.match(business, />Xero</);
  assert.match(business, /Advertiser inquiries/);
  assert.match(business, /Website signups/);
});

test("sidebar and More menu list the same destinations", () => {
  const side = html.slice(html.indexOf('<nav class="sidebar-nav">'), html.indexOf("sidebar-footer"));
  const more = html.slice(html.indexOf("more-sheet-panel"), html.indexOf("moreSignOut"));
  const dests = (block) => {
    const hrefs = [...block.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    const routes = [...block.matchAll(/data-route="([^"]+)"/g)].map((m) => "#" + m[1]);
    return [...hrefs, ...routes].sort();
  };
  assert.deepEqual(dests(side).filter((d) => d !== "#dashboard"), dests(more));
});
