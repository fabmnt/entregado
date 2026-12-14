// Disposable inbox on the isolated Compose network. Never log verification URLs.
import { createServer } from "node:http"
const links = new Map()
createServer(async (request, response) => {
  if (request.method === "POST") {
    let body = ""
    for await (const chunk of request) body += chunk
    const { to, text } = JSON.parse(body)
    links.set(to[0], text.slice(text.indexOf(": ") + 2))
    return response.end("{}")
  }
  const email = decodeURIComponent(request.url.slice(1))
  const link = links.get(email)
  links.delete(email)
  response.writeHead(link ? 200 : 404)
  response.end(link)
}).listen(8080)
