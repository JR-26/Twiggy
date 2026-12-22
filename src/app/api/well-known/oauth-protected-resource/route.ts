/** RFC 9728 protected-resource metadata so MCP clients understand the 401 challenge. */
export const GET = (req: Request) => {
  const origin = new URL(req.url).origin;
  return Response.json(
    {
      resource: `${origin}/mcp`,
      bearer_methods_supported: ['header'],
      resource_name: 'Twiggy MCP',
      resource_documentation: `${origin}/connect`,
    },
    { headers: { 'Access-Control-Allow-Origin': '*' } },
  );
};
