// All effeck.* domains permanently redirect to the single VibeLang site.
export default {
  fetch(request) {
    const url = new URL(request.url)
    const path = url.pathname === "/index.html" ? "/" : url.pathname.replace(/\.html$/, "")
    const response = Response.redirect("https://vibelang.sh" + path + url.search, 301)
    try {
      console.info({ event: "site.redirect", status: response.status, rewritten: path !== url.pathname })
    } catch {
      // Logging must never disrupt a redirect.
    }
    return response
  }
}
