import assert from "node:assert/strict";
import { test } from "node:test";
import { githubProxy } from "../src/surfaces/desktop/github-login.js";

test("GitHub 登录使用系统为该地址选择的代理，尊重直连和已有环境变量", () => {
  const route = "PROXY 127.0.0.1:7890; DIRECT";
  assert.equal(githubProxy(route, {}), "http://127.0.0.1:7890");
  assert.equal(githubProxy("SOCKS5 [::1]:1080", {}), "socks5://[::1]:1080");
  assert.equal(githubProxy("DIRECT; " + route, {}), undefined);
  assert.equal(githubProxy(route, { https_proxy: "http://proxy.example:8080" }), undefined);
  assert.equal(githubProxy("PROXY localhost:99999", {}), undefined);
  assert.equal(githubProxy("", {}), undefined);
});
