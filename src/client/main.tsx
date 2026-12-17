import { render } from "preact"
import Router, { Route } from "preact-router"
import { createBaseHistory, installApiBasePrefix } from "@shopg41/ui"
import { installDemoFetch } from "./lib/demo"
import "@shopg41/ui/tokens.css"
import Layout from "./components/Layout"
import Login from "./pages/Login"
import Composer from "./pages/Composer"
import Calendar from "./pages/Calendar"
import Posts from "./pages/Posts"
import Inbox from "./pages/Inbox"
import Settings from "./pages/Settings"
import "./index.css"

// Prefix root-absolute /api calls with the mount base before anything fetches.
installApiBasePrefix()
// Signed-out visitors get a populated demo workspace (see lib/demo.ts).
installDemoFetch()

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(new URL("sw.js", document.baseURI)).catch(() => {})
  })
}

render(
  <Router history={createBaseHistory()}>
    <Route path="/login" component={Login} />
    <Route path="/" component={Layout} default>
      <Route path="/" component={Composer} />
      <Route path="/calendar" component={Calendar} />
      <Route path="/posts" component={Posts} />
      <Route path="/inbox" component={Inbox} />
      <Route path="/settings" component={Settings} />
    </Route>
  </Router>,
  document.getElementById("root")!,
)
