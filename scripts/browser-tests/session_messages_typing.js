// Run with playwright-cli run-code --filename <this file> against the synthetic server.
async (page) => {
  const origin = new URL(page.url()).origin
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic loopback fixture required')
  await page.waitForFunction(() => window.ready && window.synthetic)
  const check = (value, message) => { if (!value) throw new Error(message) }
  const results = []
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(origin); await page.waitForFunction(() => window.ready)
    await page.getByRole('button', { name: 'Nova conversa', exact: true }).click()
    const recipient = page.getByRole('textbox', { name: 'Telefone com país e DDD ou LID', exact: true })
    await recipient.fill('5511000000999')
    await recipient.evaluate(el => { window.recipientNode = el; el.setSelectionRange(2, 8, 'backward') })
    for (let i = 0; i < 10; i++) await page.evaluate(() => window.synthetic.change())
    check(await recipient.evaluate(el => el === window.recipientNode && el === document.activeElement && el.value === '5511000000999' && el.selectionStart === 2 && el.selectionEnd === 8 && el.selectionDirection === 'backward'), 'recipient lost state')
    const contact = page.getByRole('textbox', { name: 'Buscar contato', exact: true })
    await contact.fill('Contato')
    await page.waitForFunction(() => window.synthetic.calls.some(call => call.url === 'synthetic-contacts'))
    check(await recipient.inputValue() === '5511000000999', 'contact search erased recipient')
    check(await contact.evaluate(el => el === document.activeElement && el.value === 'Contato'), 'contact search lost focus')
    await page.getByRole('button', { name: 'Nova conversa', exact: true }).click()
    await page.getByRole('button', { name: /Contato sintético Mensagem/ }).click()
    const draft = page.getByRole('textbox', { name: 'Mensagem', exact: true })
    await draft.fill(''); await draft.evaluate(el => window.editorNode = el)
    for (const chunk of ['Olá, ', 'ação ', 'e atenção ', 'à mensagem.']) {
      await page.keyboard.type(chunk); await page.evaluate(() => window.synthetic.change())
    }
    check(await draft.inputValue() === 'Olá, ação e atenção à mensagem.', 'continuous typing lost text')
    check(await draft.evaluate(el => el === window.editorNode && el === document.activeElement), 'live updates replaced editor')
    await draft.fill('Mensagem teste antes da atualização')
    await draft.evaluate(el => el.setSelectionRange(0, 8, 'backward'))
    await page.evaluate(() => window.synthetic.incoming())
    await page.getByText('Atualização sintética', { exact: true }).waitFor()
    check(await draft.evaluate(el => el.selectionStart === 0 && el.selectionEnd === 8 && el.selectionDirection === 'backward'), 'history update collapsed selection')
    await page.keyboard.type('Teste')
    check(await draft.inputValue() === 'Teste teste antes da atualização', 'selected text replacement failed')
    await draft.evaluate(el => el.setSelectionRange(1, 5, 'backward'))
    await page.evaluate(() => window.synthetic.outerRender())
    check(await draft.evaluate(el => el === window.editorNode && el === document.activeElement && el.selectionStart === 1 && el.selectionEnd === 5 && el.selectionDirection === 'backward'), 'outer render lost focus/selection')
    await draft.evaluate(el => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      el.value = 'ação em composição'
    })
    await page.evaluate(() => { window.synthetic.change(); window.synthetic.outerRender() })
    check(await draft.evaluate(el => el === document.activeElement && el === window.editorNode && el.value === 'ação em composição'), 'composition was interrupted')
    await draft.evaluate(el => {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    })
    await page.waitForFunction(() => !window.synthetic.app.messages.deferredRender)
    check(await draft.evaluate(el => el === document.activeElement && el.value === 'ação em composição'), 'composition end lost text')
    if (width === 390) {
      await page.getByRole('button', { name: 'Voltar às conversas', exact: true }).click()
      await page.getByRole('button', { name: /Contato sintético Mensagem/ }).click()
      check(await draft.inputValue() === 'ação em composição', 'back/reopen lost draft')
    }
    await draft.fill('Envio exclusivamente sintético')
    await page.getByRole('button', { name: 'Enviar', exact: true }).click()
    check(await draft.inputValue() === '', 'send did not clear editor')
    check(await page.getByRole('button', { name: 'Enviar', exact: true }).isDisabled(), 'duplicate send enabled')
    await draft.fill('Próximo rascunho')
    await page.evaluate(() => window.synthetic.accept())
    await page.waitForFunction(() => !document.querySelector('[data-chat="send"]').disabled)
    check(await draft.inputValue() === 'Próximo rascunho', 'late acceptance erased next draft')
    await page.evaluate(() => window.synthetic.forbid())
    check(await page.getByRole('alert').innerText().then(text => text.includes('permissões')), 'revocation did not clear private view')
    check(await page.getByRole('textbox', { name: 'Mensagem', exact: true }).count() === 0, 'revocation retained editor')
    await page.evaluate(() => window.synthetic.switchSession())
    await page.getByRole('button', { name: 'Nova conversa', exact: true }).click()
    check(await recipient.inputValue() === '', 'recipient leaked between sessions')
    await page.getByRole('button', { name: 'Nova conversa', exact: true }).click()
    await page.getByRole('button', { name: /Contato sintético Mensagem/ }).click()
    check(await draft.inputValue() === '', 'draft leaked between sessions')
    results.push({ width, passed: true, outgoing: 'synthetic adapter only' })
  }
  await page.evaluate(results => window.typingResults = results, results)
}
