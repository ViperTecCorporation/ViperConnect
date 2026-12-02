// Pass this function to playwright-cli run-code. Assets come from DEV; all API
// requests are mocked in this isolated browser session. No real record is edited.
async (page) => {
  await page.unroute('http://localhost:19876/**')
  const fixture = {
    bridges: [], calls: [], accounts: [], sessions: [], lineGroups: [],
    companies: [{ id: 'qa-company', label: 'Empresa sintética', enabled: true }],
    extensionGroups: [{ id: 'qa-group', label: 'Atendimento sintético', companyId: 'qa-company', enabled: true, extensionIds: ['qa-1001'] }],
    extensions: [{ id: 'qa-1001', username: '91001', dialNumber: '1001', displayName: 'Ramal sintético', companyId: 'qa-company', enabled: true, type: 'both',
      extensionGroupIds: ['qa-group'], extensionGroupDistances: { 'qa-group': 2 }, extensionGroupPermissions: { 'qa-group': { inbound: true, outbound: true } } }],
    registrations: { webrtc: [], sipRtp: [] }, zapoLines: [],
  }
  await page.route('http://localhost:19876/**', async route => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/' || pathname === '/index.html' || ['/app/', '/logos/', '/favicon', '/socket.io/'].some(prefix => pathname.startsWith(prefix))) return route.continue()
    let body = { data: [], devices: [], tasks: [], draftManagement: false }
    if (pathname === '/manager/me') body = { user: { id: 'qa-admin', name: 'Synthetic QA', username: 'qa', role: 'admin' } }
    else if (pathname === '/sessions') body = { data: [] }
    else if (pathname === '/admin/voip/bootstrap') body = fixture
    else if (route.request().method() === 'PUT' && pathname === '/admin/voip/console/extensionGroups/qa-group') {
      const data = route.request().postDataJSON()
      fixture.extensions[0].extensionGroupPermissions['qa-group'] = data.extensionPermissions['qa-1001']
      await page.evaluate(value => { window.__voipQaLastRequest = value }, data)
      body = { config: fixture }
    } else if (route.request().method() === 'PUT' && pathname === '/admin/voip/console/extensions/qa-1001') {
      const data = route.request().postDataJSON()
      fixture.extensions[0].extensionGroupPermissions = data.extensionGroupPermissions
      await page.evaluate(value => { window.__voipQaLastRequest = value }, data)
      body = { config: fixture }
    } else if (route.request().method() !== 'GET') return route.abort()
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.addInitScript(() => sessionStorage.setItem('whatsappApiToken', 'synthetic-qa-token'))
  await page.setViewportSize({ width: 1365, height: 900 })
  await page.goto('http://localhost:19876/')
}
