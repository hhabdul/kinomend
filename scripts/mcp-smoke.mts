/** Starts the MCP server like Claude does and calls a few tools. Run: npx tsx scripts/mcp-smoke.mts */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const client = new Client({ name: 'smoke', version: '1.0.0' })
await client.connect(new StdioClientTransport({ command: 'node_modules/.bin/tsx', args: ['mcp/server.mts'] }))
const tools = await client.listTools()
console.log(`${tools.tools.length} tools: ${tools.tools.map(t => t.name).join(', ')}`)
const show = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args })
  const parts = (r.content as { type: string; text?: string; data?: string }[]).map(c => c.type === 'text' ? c.text : `[${c.type} ${Math.round((c.data?.length ?? 0) * 0.75 / 1024)} KB]`)
  console.log(`\n=== ${name} ${JSON.stringify(args)}${r.isError ? ' (error)' : ''}\n${parts.join('\n').slice(0, 1400)}`)
}
for (const [name, args] of JSON.parse(process.argv[2] ?? '[]') as [string, Record<string, unknown>][]) await show(name, args)
await client.close()
