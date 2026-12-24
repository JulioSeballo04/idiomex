// Testes de ponta a ponta: simulam professor e alunos usando o app no navegador.
// Rodar com: npm run test:e2e (veja testes/README.md)
const h = require('./harness');
const fs = require('fs');
const path = require('path');
const { SITE, caso, esperar } = h;
const id = Date.now().toString(36);
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

function dataDaqui(dias) {
  const d = new Date(); d.setDate(d.getDate() + dias);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

(async () => {
  const servidor = await h.subirSite();
  // CHROMIUM_PATH: outro Chromium já instalado, quando o do Playwright não está baixado
  const browser = await h.chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const ctxP = await h.novoContexto(browser);
  const prof = await h.novaPagina(ctxP);
  const ctxA = await h.novoContexto(browser);
  const aluno = await h.novaPagina(ctxA);
  let codigo = '';

  console.log('\nCadastro e login');
  await caso('tela de login: "Entrar com Google" e também e-mail e senha, com "Esqueci minha senha"', async () => {
    await prof.goto(`${SITE}/index.html`);
    esperar(await prof.isVisible('button:has-text("Entrar com Google")'), 'sem botão do Google');
    esperar(await prof.isVisible('#loginEmail') && await prof.isVisible('#loginSenha'), 'sem campos de e-mail e senha');
    esperar(await prof.isVisible('text=Esqueci minha senha'), 'sem "Esqueci minha senha"');
  });

  await caso('cadastro: com Google ou com qualquer e-mail e senha', async () => {
    await prof.goto(`${SITE}/index.html`);
    await prof.click('#btn-aba-cadastro');
    esperar(await prof.$('#form-cadastro button:has-text("Criar conta com Google")'), 'sem botão "Criar conta com Google"');
    esperar(await prof.isVisible('#cadEmail') && await prof.isVisible('#cadSenha') && await prof.isVisible('#btn-cadastro-email'), 'sem cadastro com e-mail');
  });

  await caso('cadastro do aluno: o código do professor vem logo depois de "Sou", em destaque', async () => {
    await prof.goto(`${SITE}/index.html`);
    await prof.click('#btn-aba-cadastro');
    const campos = await prof.$$eval('#form-cadastro > .campo:not(.oculto)', (els) => els.map((e) => e.id || e.querySelector('label').textContent.trim()));
    esperar(campos[1] === 'campo-codigo', 'ordem dos campos: ' + campos.join(', '));
    esperar(await prof.$('#campo-codigo.campo-codigo-destaque .obrigatorio'), 'código sem destaque de obrigatório');
    await prof.click('#form-cadastro button[type=submit]');
    await prof.waitForSelector('#campo-codigo.faltando', { timeout: 3000 });
    esperar(/código do professor/.test(await prof.textContent('#status-cadastro')), 'sem aviso do código');
    await prof.fill('#cadCodigo', 'P');
    esperar(!(await prof.$('#campo-codigo.faltando')), 'destaque de erro continuou depois de digitar');
  });

  await caso('regras do Firestore desatualizadas: o cadastro explica o problema (não fala em "gerar código")', async () => {
    // Simula regras antigas, sem a parte de codigosProfessor, e depois devolve as atuais
    const atuais = fs.readFileSync(path.join(__dirname, '../firestore.rules'), 'utf8');
    const antigas = atuais.replace(/match \/codigosProfessor\/\{codigo\} \{[\s\S]*?\n    \}\n/, '');
    esperar(antigas !== atuais, 'não consegui montar as regras antigas');
    const publicar = (conteudo) => fetch('http://127.0.0.1:8089/emulator/v1/projects/demo-idiomex:securityRules', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: conteudo }] } })
    });
    await publicar(antigas);
    try {
      const ctx = await h.novoContexto(browser); const p = await h.novaPagina(ctx);
      await h.cadastrar(p, { tipo: 'professor', nome: 'Prof Velho', email: `velho-${id}@t.com` });
      await p.waitForFunction(() => /regras do Firestore/.test(document.getElementById('status-cadastro').textContent), null, { timeout: 10000 });
      await ctx.close();
    } finally {
      await publicar(atuais);
    }
  });

  await caso('professor se cadastra com Google; nome em branco usa o nome da conta Google', async () => {
    await h.cadastrar(prof, { tipo: 'professor', nome: '', nomeGoogle: 'Ana Google', email: `ana-${id}@t.com` });
    await prof.waitForURL('**/professor.html', { timeout: 10000 });
    await prof.waitForFunction(() => /^PROF-/.test(document.getElementById('codigo-professor').textContent), null, { timeout: 10000 });
    codigo = await prof.textContent('#codigo-professor');
    await prof.waitForFunction(() => document.getElementById('nome-usuario').textContent === 'Ana Google', null, { timeout: 5000 });
  });

  console.log('\nBaixar o app no celular');
  await caso('no computador, sem botão "Baixar o app"', async () => {
    await prof.goto(`${SITE}/index.html`);
    await prof.waitForSelector('.cartao-auth');
    esperar(!(await prof.$('#btn-baixar-app')), 'apareceu no computador');
  });
  await caso('no computador (Chrome/Edge), "Instalar o app no computador" aparece quando o navegador oferece', async () => {
    await prof.goto(`${SITE}/index.html`);
    await prof.waitForFunction(() => document.readyState === 'complete' && typeof baixarApp === 'function', null, { timeout: 10000 });
    await dormir(500);
    await prof.evaluate(() => {
      const e = new Event('beforeinstallprompt');
      e.prompt = () => { window.__pediuInstalar = true; };
      e.userChoice = Promise.resolve({ outcome: 'dismissed' });
      window.dispatchEvent(e);
    });
    await prof.waitForSelector('#btn-baixar-app:has-text("Instalar o app no computador")', { timeout: 3000 });
    await prof.evaluate(() => document.getElementById('btn-baixar-app').click()); // o aviso do emulador cobre o rodapé
    await prof.waitForFunction(() => window.__pediuInstalar === true, null, { timeout: 3000 });
  });
  {
    const ctxCel = await h.novoContexto(browser, { celular: true, viewport: { width: 390, height: 760 },
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36' });
    const cel = await h.novaPagina(ctxCel);
    await caso('no celular, a tela de entrar tem "Baixar o app no celular" e ensina a instalar', async () => {
      await cel.goto(`${SITE}/index.html`);
      await cel.waitForSelector('#btn-baixar-app', { timeout: 5000 });
      await cel.click('#btn-baixar-app');
      await cel.waitForFunction(() => true);
      await new Promise((r) => setTimeout(r, 300));
      esperar(/tela inicial/i.test(cel.ultimoDialogo || ''), 'sem instruções de instalação: ' + cel.ultimoDialogo);
    });
    await caso('no celular, o botão usa o "instalar" do navegador quando ele oferece', async () => {
      await cel.goto(`${SITE}/index.html`);
      await cel.waitForSelector('#btn-baixar-app');
      await cel.evaluate(() => {
        const e = new Event('beforeinstallprompt');
        e.prompt = () => { window.__pediuInstalar = true; };
        e.userChoice = Promise.resolve({ outcome: 'accepted' });
        window.dispatchEvent(e);
      });
      await cel.click('#btn-baixar-app');
      await cel.waitForFunction(() => window.__pediuInstalar && !document.getElementById('btn-baixar-app'), null, { timeout: 3000 });
    });
    esperar(cel.erros.length === 0, 'erros: ' + cel.erros.join('; '));
    await ctxCel.close();
  }

  console.log('\nConta com e-mail e senha (sem Google)');
  {
    const ctxE = await h.novoContexto(browser);
    const ze = await h.novaPagina(ctxE);
    const emailZe = `ze-${id}@outlook.com`;
    const linkDeConfirmacao = async (email) => {
      const r = await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-idiomex/oobCodes');
      const codigos = (await r.json()).oobCodes.filter((c) => c.email === email && c.requestType === 'VERIFY_EMAIL');
      return codigos.length ? codigos[codigos.length - 1] : null;
    };
    // Sai da conta (o painel volta sozinho para a tela inicial) e espera a tela carregar
    const sairDaConta = async () => {
      if (!ze.url().includes('index.html')) {
        await Promise.all([ze.waitForURL('**/index.html', { timeout: 10000 }), ze.evaluate(() => auth.signOut())]);
      } else await ze.evaluate(() => auth.signOut());
      await ze.waitForLoadState('load');
      await ze.waitForFunction(() => typeof auth !== 'undefined' && !auth.currentUser, null, { timeout: 8000 });
    };
    await caso('aluno cria conta com e-mail: recebe o link de confirmação e ainda não entra', async () => {
      await ze.goto(`${SITE}/index.html`);
      await ze.click('#btn-aba-cadastro');
      await ze.selectOption('#cadTipo', 'aluno');
      await ze.fill('#cadNome', 'Zé Sem Google');
      await ze.fill('#cadCodigo', codigo);
      await ze.fill('#cadEmail', emailZe);
      await ze.fill('#cadSenha', 'senha123');
      await ze.click('#btn-cadastro-email');
      await ze.waitForSelector('#aviso-confirmar-email:not([hidden])', { timeout: 8000 });
      esperar((await ze.textContent('#texto-confirmar-email')).includes(emailZe), 'aviso sem o e-mail');
      esperar(await ze.isVisible('.aviso-spam:has-text("pasta Spam")'), 'sem o aviso de que o e-mail cai no spam');
      const link = await linkDeConfirmacao(emailZe);
      esperar(link, 'o e-mail de confirmação não foi enviado');
      esperar(decodeURIComponent(link.oobLink).includes('/acao.html'), 'o link do e-mail não leva para a página do Idiomex');
      await ze.click('button:has-text("Já confirmei meu e-mail")');
      await ze.waitForFunction(() => /Ainda não está confirmado/.test(document.getElementById('status-confirmar-email').textContent), null, { timeout: 8000 });
      esperar(ze.url().endsWith('index.html'), 'entrou sem confirmar o e-mail');
    });
    await caso('o link do e-mail abre a página do Idiomex: "E-mail confirmado!"', async () => {
      const pg = await h.novaPagina(ctxE);
      const { oobCode } = await linkDeConfirmacao(emailZe);
      await pg.goto(`${SITE}/acao.html?mode=verifyEmail&oobCode=${oobCode}&apiKey=x&lang=pt-BR`);
      await pg.waitForSelector('h1:has-text("E-mail confirmado!")', { timeout: 8000 });
      await pg.goto(`${SITE}/acao.html?mode=verifyEmail&oobCode=${oobCode}&apiKey=x`);
      await pg.waitForSelector('h1:has-text("Esse link não vale mais")', { timeout: 8000 });
      esperar(pg.erros.length === 0, 'erros: ' + pg.erros.join('; '));
      await pg.close();
    });
    await caso('depois de clicar no link do e-mail, "Já confirmei" termina o cadastro e abre o painel do aluno', async () => {
      await ze.click('button:has-text("Já confirmei meu e-mail")');
      await ze.waitForURL('**/dicionario.html', { timeout: 10000 });
      await ze.waitForFunction(() => document.getElementById('titulo-topo').textContent === 'Zé Sem Google', null, { timeout: 8000 });
    });
    await caso('entrar com e-mail e senha: senha errada avisa; certa abre o painel', async () => {
      await sairDaConta();
      await ze.fill('#loginEmail', emailZe);
      await ze.fill('#loginSenha', 'errada99');
      await ze.click('#form-login button:has-text("Entrar"):not(:has-text("Google"))');
      await ze.waitForFunction(() => /incorretos/.test(document.getElementById('status-login').textContent), null, { timeout: 8000 });
      await ze.fill('#loginSenha', 'senha123');
      await ze.click('#form-login button:has-text("Entrar"):not(:has-text("Google"))');
      await ze.waitForURL('**/dicionario.html', { timeout: 10000 });
    });
    await caso('"Esqueci minha senha" manda o link para criar uma senha nova', async () => {
      await sairDaConta();
      await ze.fill('#loginEmail', emailZe);
      await ze.click('text=Esqueci minha senha');
      await ze.waitForFunction(() => /enviamos um link/.test(document.getElementById('status-login').textContent), null, { timeout: 8000 });
      const r = await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-idiomex/oobCodes');
      const pedido = (await r.json()).oobCodes.filter((c) => c.email === emailZe && c.requestType === 'PASSWORD_RESET').pop();
      esperar(pedido, 'e-mail de nova senha não foi enviado');
      // O link abre a página do Idiomex para criar a senha nova
      await ze.goto(`${SITE}/acao.html?mode=resetPassword&oobCode=${pedido.oobCode}&apiKey=x`);
      await ze.waitForSelector('h1:has-text("Crie uma senha nova")', { timeout: 8000 });
      await ze.fill('#senhaNova', 'novaSenha1');
      await ze.fill('#senhaNova2', 'outra');
      await ze.click('button:has-text("Salvar senha nova")');
      esperar(/diferentes/.test(await ze.textContent('#status-senha')), 'não avisou senhas diferentes');
      await ze.fill('#senhaNova2', 'novaSenha1');
      await ze.click('button:has-text("Salvar senha nova")');
      await ze.waitForSelector('h1:has-text("Senha alterada!")', { timeout: 8000 });
      await ze.click('a:has-text("Entrar no Idiomex")');
      await ze.waitForURL('**/index.html?email=*');
      esperar((await ze.inputValue('#loginEmail')) === emailZe, 'e-mail não veio preenchido');
      await ze.fill('#loginSenha', 'novaSenha1');
      await ze.click('#form-login button:has-text("Entrar"):not(:has-text("Google"))');
      await ze.waitForURL('**/dicionario.html', { timeout: 10000 });
      await sairDaConta();
    });
    await caso('conta de e-mail que entra sem ter confirmado volta para o aviso de confirmação', async () => {
      const outro = `nao-confirmou-${id}@t.com`;
      await ze.evaluate(([e]) => auth.createUserWithEmailAndPassword(e, 'senha123').then(() => auth.signOut()), [outro]);
      await ze.goto(`${SITE}/index.html`);
      await ze.fill('#loginEmail', outro);
      await ze.fill('#loginSenha', 'senha123');
      await ze.click('#form-login button:has-text("Entrar"):not(:has-text("Google"))');
      await ze.waitForSelector('#aviso-confirmar-email:not([hidden])', { timeout: 8000 });
      esperar(ze.url().endsWith('index.html'), 'entrou sem confirmar');
    });
    esperar(ze.erros.length === 0, 'erros na página: ' + ze.erros.join('; '));
    await ctxE.close();
  }

  await caso('código inválido não deixa conta "presa": dá pra cadastrar de novo com o mesmo e-mail', async () => {
    await h.cadastrar(aluno, { tipo: 'aluno', nome: 'Bia', nomeGoogle: 'Beatriz Souza', email: `bia-${id}@t.com`, codigo: 'PROF-ZZZZ' });
    await aluno.waitForFunction(() => /inválido/i.test(document.getElementById('status-cadastro').textContent), null, { timeout: 8000 });
    await h.cadastrar(aluno, { tipo: 'aluno', nome: 'Bia', nomeGoogle: 'Beatriz Souza', email: `bia-${id}@t.com`, codigo });
    await aluno.waitForURL('**/dicionario.html', { timeout: 8000 }).catch(async () => {
      throw new Error('ficou na tela de cadastro: ' + await aluno.textContent('#status-cadastro'));
    });
  });
  if (!aluno.url().includes('dicionario')) {
    await h.cadastrar(aluno, { tipo: 'aluno', nome: 'Bia', nomeGoogle: 'Beatriz Souza', email: `bia2-${id}@t.com`, codigo });
    await aluno.waitForURL('**/dicionario.html', { timeout: 10000 });
  }

  await caso('quem já está logado e abre a tela inicial vai direto para o painel', async () => {
    await aluno.goto(`${SITE}/index.html`);
    await aluno.waitForURL('**/dicionario.html', { timeout: 8000 });
  });

  await caso('nome digitado no cadastro substitui o nome da conta Google', async () => {
    await aluno.waitForFunction(() => document.getElementById('titulo-topo').textContent === 'Bia', null, { timeout: 8000 });
  });

  await caso('"Entrar com Google" sem cadastro leva para completar o cadastro, com o nome do Google', async () => {
    const ctx = await h.novoContexto(browser); const p = await h.novaPagina(ctx);
    await h.usarContaGoogle(p, { email: `novo-${id}@t.com`, nome: 'Carla Nova' });
    await p.click('button:has-text("Entrar com Google")');
    await p.waitForSelector('#form-cadastro:not(.oculto)', { timeout: 8000 });
    esperar((await p.inputValue('#cadNome')) === 'Carla Nova', 'nome não veio do Google');
    esperar(/Falta pouco/.test(await p.textContent('#status-cadastro')), 'sem instrução para completar');
    await p.fill('#cadCodigo', codigo);
    await p.click('#form-cadastro button[type=submit]');
    await p.waitForURL('**/dicionario.html', { timeout: 10000 });
    await ctx.close();
  });

  await caso('conta nova de e-mail e senha criada por fora do app não consegue criar perfil', async () => {
    const ctx = await h.novoContexto(browser); const p = await h.novaPagina(ctx);
    await p.goto(`${SITE}/index.html`);
    // Cria a conta pelo Firebase (como um script faria) e tenta gravar o perfil direto
    // no servidor do banco, com o token dessa conta
    const { uid, token } = await p.evaluate(async () => {
      const cred = await auth.createUserWithEmailAndPassword('intruso@t.com', 'senha123');
      return { uid: cred.user.uid, token: await cred.user.getIdToken() };
    });
    const r = await fetch(`http://127.0.0.1:8089/v1/projects/demo-idiomex/databases/(default)/documents/usuarios/${uid}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ fields: { nome: { stringValue: 'X' }, tipo: { stringValue: 'professor' } } })
    });
    esperar(r.status === 403, `perfil foi aceito (HTTP ${r.status})`);
    await ctx.close();
  });

  console.log('\nVocabulário do aluno');
  await aluno.waitForSelector('#input-palavra-en');
  await caso('adicionar palavra gera frases e manda o token de login para a IA', async () => {
    await aluno.fill('#input-palavra-en', 'apple'); await aluno.fill('#input-palavra-pt', 'maçã');
    await aluno.click('.formulario-palavra button[type=submit]');
    await aluno.click('.letra-tab:has-text("A")');
    await aluno.waitForSelector('.cartao-palavra .frase-exemplo:has-text("I like the apple")', { timeout: 8000 });
    esperar(ctxA.pedidosIA.length >= 1 && ctxA.pedidosIA[0].auth.startsWith('Bearer '), 'sem token');
  });

  await caso('palavra repetida avisa e NÃO apaga o que foi digitado', async () => {
    await aluno.fill('#input-palavra-en', 'Apple'); await aluno.fill('#input-palavra-pt', 'maçã de novo');
    await aluno.click('.formulario-palavra button[type=submit]');
    await aluno.waitForFunction(() => /já está/.test(document.getElementById('status-palavra').textContent), null, { timeout: 5000 });
    const v = await aluno.inputValue('#input-palavra-pt');
    esperar(v === 'maçã de novo', `campo ficou "${v}"`);
    await aluno.fill('#input-palavra-en', ''); await aluno.fill('#input-palavra-pt', '');
  });

  await caso('clique duplo em "Adicionar" não cria a palavra duas vezes', async () => {
    await aluno.fill('#input-palavra-en', 'banana'); await aluno.fill('#input-palavra-pt', 'banana');
    await aluno.dblclick('.formulario-palavra button[type=submit]');
    await dormir(2500);
    const n = await aluno.evaluate(() => cacheDePalavras.filter((p) => p.palavraEn.toLowerCase() === 'banana').length);
    esperar(n === 1, `${n} palavras "banana"`);
  });

  await caso('quando a IA falha, dá pra tentar gerar as frases de novo', async () => {
    const ctx = await h.novoContexto(browser, { iaFalha: true });
    const p = await h.novaPagina(ctx);
    await h.cadastrar(p, { tipo: 'aluno', nome: 'Caio', email: `caio-${id}@t.com`, codigo });
    await p.waitForURL('**/dicionario.html', { timeout: 10000 });
    await p.waitForSelector('#input-palavra-en');
    await p.fill('#input-palavra-en', 'cat'); await p.fill('#input-palavra-pt', 'gato');
    await p.click('.formulario-palavra button[type=submit]');
    await p.click('.letra-tab:has-text("C")');
    await p.waitForSelector('.frase-exemplo:has-text("Não foi possível")', { timeout: 8000 });
    const botao = await p.$('button:has-text("Tentar de novo")');
    esperar(botao, 'sem botão "Tentar de novo"');
    ctx.iaFalha = false;
    await botao.click();
    await p.waitForSelector('.frase-exemplo:has-text("I like the cat")', { timeout: 8000 });
    await ctx.close();
  });

  await caso('remover palavra pede confirmação', async () => {
    aluno.ultimoDialogo = null;
    await aluno.click('.letra-tab:has-text("B")');
    await aluno.click('.cartao-palavra .remover');
    await dormir(800);
    esperar(aluno.ultimoDialogo && /remover|excluir/i.test(aluno.ultimoDialogo), 'removeu sem perguntar');
  });

  await caso('anotação da palavra: salvar fecha o editor e mostra o texto', async () => {
    await aluno.click('.letra-tab:has-text("A")');
    await aluno.click('.btn-add-nota-palavra');
    await aluno.fill('textarea[id^="edicao-nota-"]', 'fruta vermelha');
    await aluno.click('.edicao-nota-palavra .btn-primario');
    await aluno.waitForSelector('.nota-palavra:has-text("fruta vermelha")', { timeout: 5000 });
    esperar(!(await aluno.$('textarea[id^="edicao-nota-"]')), 'editor continuou aberto');
  });

  await caso('tradução errada: a IA avisa e um clique corrige ("fees" ≠ "juros")', async () => {
    await aluno.fill('#input-palavra-en', 'fees'); await aluno.fill('#input-palavra-pt', 'Juros');
    await aluno.click('.formulario-palavra button[type=submit]');
    await aluno.click('.letra-tab:has-text("F")');
    await aluno.waitForSelector('.aviso-traducao:has-text("taxas, tarifas")', { timeout: 8000 });
    await aluno.click('.btn-usar-traducao:has-text("taxas")');
    await aluno.waitForFunction(() => /taxas/.test(document.querySelector('.cartao-palavra .palavra-pt').textContent), null, { timeout: 5000 });
    esperar(!(await aluno.$('.aviso-traducao')), 'aviso continuou depois de corrigir');
  });

  await caso('tradução certa não mostra aviso', async () => {
    await aluno.click('.letra-tab:has-text("A")');
    await aluno.waitForSelector('.cartao-palavra .frase-exemplo:has-text("apple")');
    esperar(!(await aluno.$('.aviso-traducao')), 'aviso apareceu para "apple = maçã"');
  });

  await caso('corrigir a tradução pelo ✎', async () => {
    aluno.respostaPrompt = 'maçã vermelha';
    await aluno.click('.cartao-palavra .btn-editar-traducao');
    await aluno.waitForSelector('.cartao-palavra .palavra-pt:has-text("maçã vermelha")', { timeout: 5000 });
    aluno.respostaPrompt = undefined;
  });

  await caso('palavra antiga (frases sem tradução) pode gerar frases já traduzidas', async () => {
    await aluno.evaluate(async () => {
      await db.collection('usuarios').doc(auth.currentUser.uid).collection('palavras').add({
        palavraEn: 'fear', traducaoPt: 'medo', idioma: 'en', criadoEm: firebase.firestore.FieldValue.serverTimestamp(),
        frasesExemplo: ['I have a fear of heights.', 'Do not let fear control you.'] });
    });
    await aluno.click('.letra-tab:has-text("F")');
    await aluno.click('button:has-text("Gerar frases com tradução")');
    await aluno.waitForSelector('.frase-exemplo:has-text("I like the fear")', { timeout: 8000 });
    esperar(await aluno.$('button:has-text("Ver tradução")'), 'frases novas sem tradução');
  });

  await caso('olho: "Ver tradução" mostra e "Ocultar tradução" esconde as traduções das frases', async () => {
    await aluno.click('.letra-tab:has-text("A")');
    const cartao = '.cartao-palavra:has(.palavra-en:has-text("apple"))';
    await aluno.waitForSelector(`${cartao}.traducoes-ocultas .btn-olho:has-text("Ver tradução")`, { timeout: 5000 });
    await aluno.click(`${cartao} .btn-olho`);
    await aluno.waitForSelector(`${cartao}:not(.traducoes-ocultas) .btn-olho.revelada:has-text("Ocultar tradução")`, { timeout: 3000 });
    esperar(await aluno.$eval(`${cartao} .frase-traducao`, (t) => t.getAttribute('aria-hidden') === 'false'), 'tradução continuou marcada como oculta');
    await aluno.click(`${cartao} .btn-olho`);
    await aluno.waitForSelector(`${cartao}.traducoes-ocultas .btn-olho:not(.revelada):has-text("Ver tradução")`, { timeout: 3000 });
  });

  await caso('quiz abre com 2 palavras e a frase tem a lacuna', async () => {
    await aluno.fill('#input-palavra-en', 'dog'); await aluno.fill('#input-palavra-pt', 'cachorro');
    await aluno.click('.formulario-palavra button[type=submit]');
    await aluno.waitForFunction(() => cacheDePalavras.filter((p) => p.frasesExemplo && p.frasesExemplo.length).length >= 2, null, { timeout: 8000 });
    await aluno.click('button:has-text("Quiz rápido")');
    const frase = await aluno.textContent('.quiz-frase');
    esperar(frase.includes('_____'), 'frase sem lacuna: ' + frase);
  });

  await caso('quiz: aluno sem palavras joga com o banco de palavras básicas; com 4 ou mais, só com as dele', async () => {
    // Quem já tem 4 palavras (a Bia): o quiz é só com as dela
    await aluno.waitForSelector('.quiz-frase', { timeout: 8000 });
    if (await aluno.evaluate(() => palavrasElegiveisParaQuiz().length >= MIN_PALAVRAS_PROPRIAS_QUIZ)) {
      // reabre: o quiz aberto antes pode ter começado quando ainda havia menos palavras com frases
      await aluno.keyboard.press('Escape');
      await aluno.click('button:has-text("Quiz rápido")');
      await aluno.waitForSelector('.quiz-frase', { timeout: 8000 });
      esperar(!(await aluno.$('.aviso-quiz-banco')), 'com 4 palavras o quiz usou o banco');
      esperar(await aluno.evaluate(() => poolDoQuiz.every((p) => !String(p.id).startsWith('banco-'))), 'palavra do banco no quiz de quem tem 4 palavras');
    }
    // Aluno novo, sem nenhuma palavra: vem o banco, com o aviso
    const ctx = await h.novoContexto(browser); const p = await h.novaPagina(ctx);
    await h.cadastrar(p, { tipo: 'aluno', nome: 'Nina', email: `nina-${id}@t.com`, codigo });
    await p.waitForURL('**/dicionario.html', { timeout: 10000 }); await p.waitForSelector('#input-palavra-en');
    await p.waitForFunction(() => professorIdDoAluno, null, { timeout: 8000 });
    await p.click('button:has-text("Quiz rápido")');
    await p.waitForSelector('.aviso-quiz-banco', { timeout: 8000 });
    await p.waitForSelector('.quiz-frase:has-text("_____")', { timeout: 3000 });
    esperar(await p.evaluate(() => poolDoQuiz.length >= 4 && poolDoQuiz.every((x) => String(x.id).startsWith('banco-'))), 'o banco não montou o quiz');
    await p.click('.btn-opcao-quiz >> nth=0');
    await p.waitForSelector('#quiz-feedback:has-text("(")', { timeout: 3000 }); // mostra a tradução da resposta
    // O banco fica guardado no aparelho: abrir de novo não pede à IA outra vez
    const pedidos = ctx.pedidosIA.filter((x) => x.corpo.tipo === 'quiz').length;
    await p.keyboard.press('Escape');
    await p.click('button:has-text("Quiz rápido")');
    await p.waitForSelector('.aviso-quiz-banco', { timeout: 5000 });
    esperar(ctx.pedidosIA.filter((x) => x.corpo.tipo === 'quiz').length === pedidos, 'pediu o banco de novo à IA');
    await ctx.close();
  });

  await caso('"Outras frases" gera os exemplos de novo', async () => {
    await aluno.keyboard.press('Escape');
    await aluno.click('.letra-tab:has-text("D")');
    await aluno.waitForSelector('.cartao-palavra:has-text("dog") .btn-outras-frases', { timeout: 5000 });
    await aluno.click('.cartao-palavra:has-text("dog") .btn-outras-frases');
    await aluno.waitForSelector('.cartao-palavra:has-text("dog") .btn-outras-frases', { timeout: 8000 });
    await aluno.click('button:has-text("Quiz rápido")'); // volta a abrir o quiz para o próximo teste (Esc)
    await aluno.waitForSelector('#modal-quiz:not(.modal-oculto)', { timeout: 5000 });
  });

  await caso('tecla Esc fecha a janela aberta', async () => {
    await aluno.keyboard.press('Escape');
    await dormir(300);
    esperar(await aluno.$eval('#modal-quiz', (m) => m.classList.contains('modal-oculto')), 'modal continuou aberto');
  });

  console.log('\nPainel do professor');
  await prof.reload();
  await prof.waitForFunction(() => /^PROF-/.test(document.getElementById('codigo-professor').textContent), null, { timeout: 10000 });
  await caso('texto de recado sendo digitado não some quando o aluno adiciona palavra', async () => {
    await prof.click('#btn-aba-alunos');
    await prof.click('.item-aluno:has-text("Bia")');
    await prof.click('.aba-detalhe:has-text("Recados")');
    const campo = 'textarea[id^="input-mensagem-"]';
    await prof.fill(campo, 'Revise os verbos');
    await aluno.fill('#input-palavra-en', 'egg'); await aluno.fill('#input-palavra-pt', 'ovo');
    await aluno.click('.formulario-palavra button[type=submit]');
    await dormir(3000);
    const v = await prof.inputValue(campo);
    esperar(v === 'Revise os verbos', `texto virou "${v}"`);
  });

  await caso('recado enviado limpa o campo e aparece para o aluno', async () => {
    await prof.click('button:has-text("Enviar recado")');
    await prof.waitForSelector('.acoes-msg .excluir', { timeout: 5000 });
    await dormir(500);
    esperar((await prof.inputValue('textarea[id^="input-mensagem-"]')) === '', 'campo não foi limpo');
    await aluno.click('.letra-tab[title="Início"]');
    await aluno.waitForSelector('#lista-mensagens .mensagem-item:has-text("Revise os verbos")', { timeout: 5000 });
  });

  await caso('excluir recado pede confirmação', async () => {
    prof.ultimoDialogo = null;
    await prof.click('.acoes-msg .excluir');
    await dormir(600);
    esperar(prof.ultimoDialogo, 'excluiu sem perguntar');
  });

  await caso('professor adiciona uma palavra ao vocabulário do aluno (com frases da IA); o aluno vê e é avisado', async () => {
    const bloco = '.aluno-bloco:has(.item-aluno:has-text("Bia"))';
    await prof.click(`${bloco} .aba-detalhe:has-text("Vocabulário")`);
    await prof.fill(`${bloco} input[id^="nova-palavra-"]`, 'bridge');
    await prof.fill(`${bloco} input[id^="nova-traducao-"]`, 'ponte');
    await prof.click(`${bloco} .form-palavra-professor button[type=submit]`);
    await prof.waitForSelector(`${bloco} .cartao-palavra:has-text("bridge"):has-text("Adicionada por você")`, { timeout: 8000 });
    esperar((await prof.inputValue(`${bloco} input[id^="nova-palavra-"]`)) === '', 'campo não foi limpo');
    // A palavra do professor não acende a "novidade" para ele mesmo
    esperar(!(await prof.$(`${bloco} .letra-tab-mini:has-text("B") .badge-novidade-letra`)), 'palavra do próprio professor marcada como novidade');
    const salva = await aluno.waitForFunction(() => cacheDePalavras.find((p) => p.palavraEn === 'bridge'), null, { timeout: 5000 }).then((h) => h.jsonValue());
    esperar(salva.traducaoPt === 'ponte' && salva.frasesExemplo.length === 2 && salva.adicionadaPor, 'palavra gravada sem frases ou sem marca do professor');
    await aluno.waitForFunction(() => notificacoesCache.some((n) => n.tipo === 'palavra-adicionada' && /bridge/.test(n.texto)), null, { timeout: 5000 });
    await aluno.click('.letra-tab:has-text("B")');
    await aluno.waitForSelector('.cartao-palavra:has-text("bridge"):has-text("Adicionada pelo professor")', { timeout: 5000 });
    // Palavra repetida é recusada
    await prof.fill(`${bloco} input[id^="nova-palavra-"]`, 'Bridge');
    await prof.fill(`${bloco} input[id^="nova-traducao-"]`, 'ponte');
    await prof.click(`${bloco} .form-palavra-professor button[type=submit]`);
    await prof.waitForSelector(`${bloco} .form-palavra-professor .status-msg:has-text("já está no vocabulário")`, { timeout: 3000 });
  });

  await caso('professor remove uma palavra que ele adicionou (e não vê o ✕ nas do aluno)', async () => {
    const bloco = '.aluno-bloco:has(.item-aluno:has-text("Bia"))';
    await prof.click(`${bloco} .cartao-palavra:has-text("bridge") .btn-remover-palavra-professor`);
    await prof.waitForSelector(`${bloco} .cartao-palavra:has-text("bridge")`, { state: 'detached', timeout: 5000 });
    await aluno.waitForFunction(() => !cacheDePalavras.some((p) => p.palavraEn === 'bridge'), null, { timeout: 5000 });
    await prof.click(`${bloco} .letra-tab-mini:has-text("E")`);
    await prof.waitForSelector(`${bloco} .cartao-palavra:has-text("egg")`, { timeout: 3000 });
    esperar(!(await prof.$(`${bloco} .cartao-palavra:has-text("egg") .btn-remover-palavra-professor`)), 'professor pode remover palavra do aluno');
  });

  await caso('aluno corrige a palavra: maiúscula mantém as frases; palavra nova gera frases de novo', async () => {
    await aluno.click('.letra-tab:has-text("E")');
    await aluno.waitForSelector('.cartao-palavra:has-text("egg")', { timeout: 5000 });
    const frasesAntes = await aluno.evaluate(() => JSON.stringify(cacheDePalavras.find((p) => p.palavraEn === 'egg').frasesExemplo));
    aluno.respostaPrompt = 'Egg';
    await aluno.click('.cartao-palavra:has-text("egg") .btn-editar-palavra');
    await aluno.waitForFunction(() => cacheDePalavras.some((p) => p.palavraEn === 'Egg'), null, { timeout: 5000 });
    esperar(await aluno.evaluate((f) => JSON.stringify(cacheDePalavras.find((p) => p.palavraEn === 'Egg').frasesExemplo) === f, frasesAntes), 'só trocar a maiúscula apagou as frases');
    // Palavra diferente (e de outra letra): frases novas e a tela vai para a letra nova
    aluno.respostaPrompt = 'omelette';
    await aluno.click('.cartao-palavra:has-text("Egg") .btn-editar-palavra');
    await aluno.waitForSelector('.cartao-palavra:has-text("omelette") .frase-exemplo:has-text("I like the omelette")', { timeout: 8000 });
    esperar((await aluno.textContent('.letra-tab.ativa')).trim().startsWith('O'), 'não foi para a letra O');
    // Volta como estava (outros testes usam "egg")
    aluno.respostaPrompt = 'egg';
    await aluno.click('.cartao-palavra:has-text("omelette") .btn-editar-palavra');
    await aluno.waitForFunction(() => cacheDePalavras.some((p) => p.palavraEn === 'egg' && p.frasesExemplo.length), null, { timeout: 8000 });
    aluno.respostaPrompt = undefined;
  });

  console.log('\nSala de aula');
  await caso('professor deixa link e documento; aluno anota e o professor lê a anotação', async () => {
    await prof.click('.aba-detalhe:has-text("Sala de aula")');
    await prof.fill('input[id^="input-link-aula-"]', 'meet.google.com/abc-defg-hij');
    await prof.click('button:has-text("Salvar link")');
    await prof.waitForSelector('.acoes-link-aula a[href="https://meet.google.com/abc-defg-hij"]', { timeout: 5000 });
    await prof.fill('input[id^="input-titulo-documento-"]', 'Lesson 1');
    await prof.fill('input[id^="input-url-documento-"]', 'https://drive.google.com/file/d/abc');
    await prof.click('button:has-text("Adicionar documento")');
    await prof.waitForSelector('.documento-aula:has-text("Lesson 1")', { timeout: 5000 });

    await aluno.click('#btn-sala-aula');
    await aluno.waitForSelector('#corpo-sala-aula a[href="https://meet.google.com/abc-defg-hij"]', { timeout: 5000 });
    await aluno.click('#corpo-sala-aula .btn-notas-documento');
    await aluno.fill('textarea[id^="nota-documento-"]', 'Past simple: verbo + ed');
    await aluno.click('button:has-text("Salvar anotações")');
    await aluno.waitForFunction(() => /salvas/.test((document.querySelector('[id^="status-nota-documento-"]') || {}).textContent), null, { timeout: 5000 });
    await aluno.click('#tela-sala-aula .btn-voltar-sala');

    await prof.click('.documento-aula .btn-notas-documento');
    await prof.waitForSelector('.bloco-notas-documento:has-text("Past simple: verbo + ed")', { timeout: 5000 });
  });

  await caso('boas-vindas: frase no idioma estudado com a tradução escondida atrás do olho', async () => {
    await aluno.click('.letra-tab[title="Início"]');
    await aluno.waitForSelector('#frase-boas-vindas .frase-bv', { timeout: 5000 });
    esperar(await aluno.$('#frase-boas-vindas.traducoes-ocultas'), 'a tradução já começou à mostra');
    await aluno.click('#frase-boas-vindas .btn-olho-bv');
    esperar(!(await aluno.$('#frase-boas-vindas.traducoes-ocultas')), 'o olho não mostrou a tradução');
    esperar((await aluno.textContent('#frase-boas-vindas .traducao-bv')).trim().length > 0, 'sem tradução');
    await aluno.click('#frase-boas-vindas .btn-olho-bv'); // volta a esconder
  });

  await caso('Sala de aula do aluno abre numa tela própria; o "voltar" do navegador volta ao Início', async () => {
    await aluno.click('.letra-tab[title="Início"]');
    await aluno.click('#btn-sala-aula');
    await aluno.waitForSelector('#tela-sala-aula:not([hidden]) #corpo-sala-aula .secao-aula-online', { timeout: 5000 });
    // Do Início, só ficam Nova palavra, Palavras recentes e Minhas anotações
    esperar(await aluno.isHidden('#painel-minhas-aulas') && await aluno.isHidden('#numeros-progresso'), 'o painel do Início continuou à mostra');
    esperar(await aluno.isVisible('.formulario-palavra'), 'Nova palavra não aparece na Sala de aula');
    esperar(!(await aluno.$('#modal-sala-aula')), 'ainda existe a janela flutuante da sala');
    await aluno.goBack();
    await aluno.waitForSelector('#tela-sala-aula', { state: 'hidden', timeout: 3000 });
    esperar(await aluno.isVisible('.formulario-palavra'), 'não voltou para o Início');
    esperar(/dicionario\.html$/.test(aluno.url()), 'saiu da página: ' + aluno.url());
  });

  await caso('painel do professor: sem a barra lateral e com o resumo do mês ao lado do calendário', async () => {
    await prof.click('#btn-aba-agenda');
    esperar(!(await prof.$('.indice-letras')), 'a barra lateral continua no painel do professor');
    await prof.waitForSelector('#resumo-mes-professor .titulo-secao:has-text("Resumo de")', { timeout: 5000 });
    await prof.click('#btn-aba-alunos'); // os próximos testes continuam na Sala de aula da Bia
  });

  await caso('professor envia um arquivo; o aluno vê e baixa o mesmo conteúdo', async () => {
    const conteudo = 'Lesson 2 — Past simple\n'.repeat(60000); // ~1,4 MB: vai em 2 pedaços
    await prof.setInputFiles('input[id^="input-arquivo-documento-"]', { name: 'lesson2.txt', mimeType: 'text/plain', buffer: Buffer.from(conteudo) });
    await prof.waitForSelector('.arquivo-escolhido:has-text("lesson2.txt")', { timeout: 3000 });
    esperar((await prof.inputValue('input[id^="input-titulo-documento-"]')) === 'lesson2', 'título não veio do nome do arquivo');
    await prof.click('button:has-text("Adicionar documento")');
    await prof.waitForSelector('.documento-aula:has-text("lesson2.txt")', { timeout: 15000 });
    await aluno.waitForFunction(() => documentosAulaCache.some((d) => d.nomeArquivo === 'lesson2.txt'), null, { timeout: 5000 });
    const baixado = await aluno.evaluate(async () => {
      const d = documentosAulaCache.find((x) => x.nomeArquivo === 'lesson2.txt');
      return { partes: d.partes, texto: await (await baixarArquivoDaAula(auth.currentUser.uid, d)).text() };
    });
    esperar(baixado.partes === 2, `partes: ${baixado.partes}`);
    esperar(baixado.texto === conteudo, 'conteúdo baixado é diferente do enviado');
  });

  await caso('arquivo acima de 10 MB é recusado com explicação', async () => {
    prof.ultimoDialogo = null;
    await prof.setInputFiles('input[id^="input-arquivo-documento-"]', { name: 'grande.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(11 * 1024 * 1024) });
    await dormir(500);
    esperar(prof.ultimoDialogo && /10 MB/.test(prof.ultimoDialogo), 'aceitou arquivo grande');
    esperar(!(await prof.$('#lista-alunos .arquivo-escolhido')), 'arquivo grande ficou escolhido');
  });

  await caso('link que não é http(s) é recusado', async () => {
    prof.ultimoDialogo = null;
    await prof.fill('input[id^="input-link-aula-"]', 'javascript:alert(1)');
    await prof.click('button:has-text("Salvar link")');
    await dormir(500);
    esperar(prof.ultimoDialogo && /link válido/.test(prof.ultimoDialogo), 'aceitou link javascript:');
  });

  console.log('\nSala de aula do professor (Documentos de aula e Banco de dados)');
  await caso('o painel abre na Agenda; no aluno, a primeira aba é a Sala de aula (e o Vocabulário vai para o fim)', async () => {
    await prof.reload();
    await prof.waitForFunction(() => /^PROF-/.test(document.getElementById('codigo-professor').textContent), null, { timeout: 10000 });
    esperar((await prof.textContent('.abas-tipo .aba-tipo >> nth=0')).trim().startsWith('Agenda'), 'Agenda não é a primeira aba');
    esperar(await prof.isVisible('#painel-aba-agenda') && await prof.isHidden('#painel-aba-sala'), 'não abriu na Agenda');
    await prof.click('#btn-aba-alunos');
    await prof.click('.item-aluno:has-text("Bia")');
    const bloco = '.aluno-bloco:has(.item-aluno:has-text("Bia"))';
    const abas = await prof.$$eval(`${bloco} .aba-detalhe`, (bs) => bs.map((b) => b.textContent.trim()));
    esperar(abas[0] === 'Sala de aula' && abas[abas.length - 1] === 'Vocabulário', 'ordem das abas: ' + abas.join(', '));
    esperar((await prof.textContent(`${bloco} .aba-detalhe.ativa`)).trim() === 'Sala de aula', 'aluno não abriu na Sala de aula');
    await prof.waitForSelector(`${bloco} input[id^="input-link-aula-"]`, { timeout: 3000 });
    await prof.click(`${bloco} .item-aluno`); // fecha o aluno
    await prof.click('#btn-aba-sala');
    await prof.waitForSelector('#janela-documentos', { state: 'visible', timeout: 3000 });
  });

  await caso('Documentos de aula: vídeo para todos os alunos; o aluno assiste no player, sem botão de baixar', async () => {
    await prof.fill('#titulo-biblioteca', 'Aula 1 em vídeo');
    await prof.setInputFiles('#arquivo-biblioteca', { name: 'aula1.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(2048, 1) });
    await prof.click('#btn-enviar-biblioteca');
    await prof.waitForSelector('.item-biblioteca:has-text("Aula 1 em vídeo"):has-text("Todos os alunos")', { timeout: 10000 });
    await aluno.waitForFunction(() => documentosDaBiblioteca().some((d) => d.titulo === 'Aula 1 em vídeo'), null, { timeout: 5000 });
    await aluno.waitForFunction(() => notificacoesCache.some((n) => n.tipo === 'documento-aula' && /Aula 1 em vídeo/.test(n.texto)), null, { timeout: 5000 });
    await aluno.click('#btn-sala-aula');
    await aluno.click('#corpo-sala-aula button:has-text("Aula 1 em vídeo")');
    await aluno.waitForSelector('#modal-visualizador:not(.modal-oculto) video.player-documento', { timeout: 8000 });
    esperar(/nodownload/.test(await aluno.getAttribute('#modal-visualizador video', 'controlslist')), 'player sem "nodownload"');
    esperar(!(await aluno.$('#modal-visualizador a[download]')), 'aluno tem botão de baixar');
    await aluno.click('#modal-visualizador .btn-fechar-modal');
    await aluno.click('#tela-sala-aula .btn-voltar-sala');
    // O professor (dono do arquivo) pode baixar
    await prof.click('.item-biblioteca:has-text("Aula 1 em vídeo") .titulo-documento');
    await prof.waitForSelector('#modal-visualizador:not(.modal-oculto) a[download]', { timeout: 8000 });
    await prof.click('#modal-visualizador .btn-fechar-modal');
  });

  await caso('PDF aparece desenhado dentro do app (sem o leitor do navegador)', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
      '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n' +
      '4 0 obj<</Length 44>>stream\nBT /F1 24 Tf 40 100 Td (Lesson 3 PDF) Tj ET\nendstream endobj\n' +
      '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
    await prof.fill('#titulo-biblioteca', 'Apostila em PDF');
    await prof.setInputFiles('#arquivo-biblioteca', { name: 'apostila.pdf', mimeType: 'application/pdf', buffer: pdf });
    await prof.click('#btn-enviar-biblioteca');
    await aluno.waitForFunction(() => documentosDaBiblioteca().some((d) => d.titulo === 'Apostila em PDF'), null, { timeout: 10000 });
    await aluno.click('#btn-sala-aula');
    await aluno.click('#corpo-sala-aula button:has-text("Apostila em PDF")');
    await aluno.waitForSelector('#modal-visualizador .paginas-pdf canvas', { timeout: 15000 });
    esperar(!(await aluno.$('#modal-visualizador iframe, #modal-visualizador embed, #modal-visualizador a[download]')), 'PDF aberto com o leitor do navegador ou com download');
    await aluno.click('#modal-visualizador .btn-fechar-modal');
    await aluno.click('#tela-sala-aula .btn-voltar-sala');
  });

  await caso('imagem: dá para dar zoom e abrir numa janela flutuante', async () => {
    await prof.fill('#titulo-biblioteca', 'Quadro da aula');
    await prof.setInputFiles('#arquivo-biblioteca', path.join(__dirname, '../assets/icon-512.png'));
    await prof.click('#btn-enviar-biblioteca');
    await aluno.waitForFunction(() => documentosDaBiblioteca().some((d) => d.titulo === 'Quadro da aula'), null, { timeout: 10000 });
    await aluno.click('#btn-sala-aula');
    await aluno.click('#corpo-sala-aula button:has-text("Quadro da aula")');
    await aluno.waitForSelector('#modal-visualizador:not(.modal-oculto) img.imagem-documento', { timeout: 8000 });
    await aluno.waitForFunction(() => document.querySelector('#modal-visualizador img').style.width, null, { timeout: 5000 });
    const largura = () => aluno.evaluate(() => document.querySelector('#modal-visualizador img').getBoundingClientRect().width);
    const antes = await largura();
    await aluno.click('#btn-zoom-mais'); await aluno.click('#btn-zoom-mais');
    esperar((await aluno.textContent('#valor-zoom')).trim() === '150%', 'zoom não foi para 150%');
    esperar(await largura() > antes * 1.4, `imagem não cresceu (${antes} -> ${await largura()})`);
    await aluno.click('#valor-zoom');
    esperar(Math.abs(await largura() - antes) < 2, 'clicar no 100% não voltou ao tamanho da janela');
    // Janela flutuante (aqui, a janela pop-up; no Chrome de verdade, a "picture in picture")
    await aluno.evaluate(() => { Object.defineProperty(window, 'documentPictureInPicture', { value: undefined, configurable: true }); });
    const [janela] = await Promise.all([ctxA.waitForEvent('page', { timeout: 5000 }), aluno.click('#modal-visualizador .btn-flutuante')]);
    await janela.waitForFunction(() => { const i = document.querySelector('img'); return i && i.naturalWidth > 0; }, null, { timeout: 5000 });
    esperar(await janela.$('.barra button[data-z="1"]'), 'janela flutuante sem zoom');
    esperar(await aluno.isHidden('#modal-visualizador'), 'o visualizador continuou na frente do app');
    await janela.close();
    await aluno.click('#tela-sala-aula .btn-voltar-sala');
  });

  await caso('notebook pequeno: folha em pé abre pela largura (legível), com "Inteira" e "Tela cheia"', async () => {
    await prof.fill('#titulo-biblioteca', 'Folha de exercícios');
    await prof.setInputFiles('#arquivo-biblioteca', path.join(__dirname, 'folha-em-pe.png'));
    await prof.click('#btn-enviar-biblioteca');
    await aluno.waitForFunction(() => documentosDaBiblioteca().some((d) => d.titulo === 'Folha de exercícios'), null, { timeout: 10000 });
    await aluno.setViewportSize({ width: 1366, height: 657 });
    try {
      await aluno.click('#btn-sala-aula');
      await aluno.click('#corpo-sala-aula button:has-text("Folha de exercícios")');
      await aluno.waitForFunction(() => { const i = document.querySelector('#modal-visualizador img'); return i && i.style.width; }, null, { timeout: 8000 });
      const medidas = () => aluno.evaluate(() => {
        const i = document.querySelector('#modal-visualizador img'), c = document.getElementById('corpo-visualizador');
        return { img: i.getBoundingClientRect(), largura: c.clientWidth, altura: c.clientHeight };
      });
      let m = await medidas();
      esperar(m.img.width >= 600, `a folha abriu pequena demais (${Math.round(m.img.width)}px)`);
      esperar(await aluno.$('#btn-ajuste-largura.ativa'), '"Largura" não ficou marcado');
      esperar(await aluno.isVisible('#btn-tela-cheia'), 'sem botão de tela cheia');
      await aluno.click('#btn-ajuste-pagina');
      m = await medidas();
      esperar(m.img.height <= m.altura + 1, 'em "Inteira" a folha não coube na altura');
      await aluno.click('#modal-visualizador .btn-fechar-modal');
      await aluno.click('#tela-sala-aula .btn-voltar-sala');
    } finally {
      await aluno.setViewportSize({ width: 1100, height: 900 });
    }
  });

  await caso('com a imagem aberta, o aluno abre ao lado a janela "Nova palavra" e adiciona palavras', async () => {
    await aluno.click('#btn-sala-aula');
    await aluno.click('#corpo-sala-aula button:has-text("Quadro da aula")');
    await aluno.waitForSelector('#modal-visualizador:not(.modal-oculto) img.imagem-documento', { timeout: 8000 });
    await aluno.click('#btn-nova-palavra-visualizador');
    await aluno.waitForSelector('#painel-palavra-visualizador:not([hidden]) #painel-palavra-en', { timeout: 3000 });
    esperar(await aluno.isVisible('#modal-visualizador img.imagem-documento'), 'a imagem sumiu ao abrir a janela de palavras');
    await aluno.fill('#painel-palavra-en', 'pairwork');
    await aluno.fill('#painel-palavra-pt', 'trabalho em dupla');
    await aluno.click('#btn-painel-palavra');
    await aluno.waitForSelector('#status-painel-palavra:has-text("adicionada")', { timeout: 10000 });
    await aluno.waitForSelector('#lista-painel-palavra .chip-palavra:has-text("pairwork")', { timeout: 3000 });
    esperar(await aluno.evaluate(() => cacheDePalavras.some((p) => p.palavraEn === 'pairwork' && p.traducaoPt === 'trabalho em dupla')), 'a palavra não foi gravada');
    esperar((await aluno.inputValue('#painel-palavra-en')) === '', 'o campo não foi limpo');
    // Repetida é recusada sem fechar nada
    await aluno.fill('#painel-palavra-en', 'Pairwork'); await aluno.fill('#painel-palavra-pt', 'x');
    await aluno.click('#btn-painel-palavra');
    await aluno.waitForSelector('#status-painel-palavra:has-text("já está")', { timeout: 3000 });
    await aluno.click('#modal-visualizador .modal-cabecalho .btn-fechar-modal');
    await aluno.evaluate(() => fecharSalaDeAula());
    // O professor não tem essa janela (não tem vocabulário próprio)
    await prof.click('#btn-aba-sala').catch(() => {});
    await prof.click('.item-biblioteca:has-text("Quadro da aula") .titulo-documento');
    await prof.waitForSelector('#modal-visualizador:not(.modal-oculto) img', { timeout: 8000 });
    esperar(!(await prof.$('#btn-nova-palavra-visualizador')), 'o professor ganhou o botão "Nova palavra"');
    await prof.click('#modal-visualizador .modal-cabecalho .btn-fechar-modal');
  });

  await caso('Documentos de aula recusa tipo que não abre no app (ex: Word)', async () => {
    await prof.setInputFiles('#arquivo-biblioteca', { name: 'apostila.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.alloc(100) });
    await prof.waitForSelector('#status-biblioteca:has-text("PDF")', { timeout: 3000 });
    esperar(await prof.isHidden('#nome-arquivo-biblioteca'), 'aceitou o Word');
  });

  await caso('"Só alguns alunos": quem não foi escolhido não vê; filtro por tipo e busca', async () => {
    await prof.fill('#titulo-biblioteca', 'Pronúncia do th');
    await prof.setInputFiles('#arquivo-biblioteca', { name: 'th.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(1024, 2) });
    await prof.check('#quem-ve-envio input[type=radio] >> nth=1');
    await prof.click('#btn-enviar-biblioteca');
    await prof.waitForSelector('#status-biblioteca:has-text("pelo menos um aluno")', { timeout: 3000 });
    await prof.check('#quem-ve-envio .alunos-quem-ve label:has-text("Caio") input');
    await prof.click('#btn-enviar-biblioteca');
    await prof.waitForSelector('.item-biblioteca:has-text("Pronúncia do th"):has-text("Caio")', { timeout: 10000 });
    await dormir(1500);
    esperar(!(await aluno.evaluate(() => documentosDaBiblioteca().some((d) => d.titulo === 'Pronúncia do th'))), 'Bia vê um arquivo que é só do Caio');
    // Filtro por tipo e busca
    await prof.click('#lista-biblioteca .filtro-tipos-documento [data-tipo="audio"]');
    esperar((await prof.$$('.item-biblioteca')).length === 1, 'filtro de áudio mostrou outros tipos');
    await prof.click('#lista-biblioteca .filtro-tipos-documento [data-tipo=""]');
    await prof.fill('#busca-biblioteca', 'pronuncia');
    esperar((await prof.$$('.item-biblioteca')).length === 1, 'busca (sem acento) não achou só o áudio');
    await prof.fill('#busca-biblioteca', '');
    await prof.dispatchEvent('#busca-biblioteca', 'input');
    // Passa a valer para a Bia também: ela vê e é avisada
    await prof.click('.item-biblioteca:has-text("Pronúncia do th") button:has-text("Quem vê")');
    await prof.check('.editor-quem-ve .alunos-quem-ve label:has-text("Bia") input');
    await prof.click('.editor-quem-ve button:has-text("Salvar")');
    await aluno.waitForFunction(() => documentosDaBiblioteca().some((d) => d.titulo === 'Pronúncia do th'), null, { timeout: 5000 });
  });

  await caso('Banco de dados mostra os documentos nas janelas dos alunos, com filtro por aluno', async () => {
    await prof.click('#btn-janela-banco');
    // Com mais de 6 documentos a lista tem páginas: a busca acha cada um
    const achar = async (titulo, outro) => {
      await prof.fill('#busca-banco', titulo);
      await prof.waitForSelector(`#lista-banco .linha-banco:has-text("${titulo}"):has-text("${outro}")`, { timeout: 8000 });
    };
    await achar('Lesson 1', 'Sala do aluno');
    await achar('Aula 1 em vídeo', 'Todos os alunos');
    await achar('Pronúncia do th', 'Caio');
    await prof.fill('#busca-banco', ''); await prof.dispatchEvent('#busca-banco', 'input');
    const bia = await prof.evaluate(() => alunosCache.find((a) => a.nome === 'Bia').id);
    await prof.selectOption('#filtro-aluno-banco', bia);
    await prof.fill('#busca-banco', 'Pronúncia do th');
    await prof.waitForSelector('#lista-banco .linha-banco:has-text("Pronúncia do th"):has-text("Bia")', { timeout: 3000 });
    esperar(!(await prof.$('#lista-banco .linha-banco:has-text("Caio")')), 'filtro da Bia mostrou linha do Caio');
    await prof.fill('#busca-banco', 'lesson 1');
    esperar((await prof.$$('#lista-banco .linha-banco')).length === 1, 'busca no banco não filtrou');
    await prof.fill('#busca-banco', ''); await prof.dispatchEvent('#busca-banco', 'input');
    await prof.selectOption('#filtro-aluno-banco', '');
    await prof.click('#btn-janela-documentos');
  });

  await caso('com muitos documentos, a lista vira páginas de 6 (professor e aluno)', async () => {
    await prof.evaluate(async () => {
      const col = db.collection('usuarios').doc(professorIdAtual).collection('biblioteca');
      for (let i = 1; i <= 5; i++) {
        const ref = col.doc();
        await ref.collection('partes').doc('0').set({ dados: firebase.firestore.Blob.fromUint8Array(new TextEncoder().encode('texto ' + i)), indice: 0 });
        await ref.set({ titulo: `Exercício ${i}`, nomeArquivo: `ex${i}.txt`, tipoArquivo: 'text/plain', tamanho: 7, partes: 1,
          paraTodos: true, alunos: [], criadoEm: firebase.firestore.FieldValue.serverTimestamp() });
      }
    });
    await prof.click('#btn-janela-documentos');
    await prof.waitForFunction(() => bibliotecaCache.length >= 8, null, { timeout: 8000 });
    const total = await prof.evaluate(() => bibliotecaCache.length);
    esperar((await prof.$$('.item-biblioteca')).length === 6, 'primeira página sem 6 documentos');
    await prof.waitForSelector('#lista-biblioteca .paginacao:has-text("Página 1 de 2")', { timeout: 3000 });
    await prof.click('#lista-biblioteca .paginacao .btn-pagina:text-is("2")');
    esperar((await prof.$$('.item-biblioteca')).length === total - 6, 'segunda página com a quantidade errada');
    // A busca volta para a primeira página
    await prof.fill('#busca-biblioteca', 'exerc');
    await prof.waitForSelector('#lista-biblioteca .item-biblioteca:has-text("Exercício 5")', { timeout: 3000 });
    esperar(!(await prof.$('#lista-biblioteca .paginacao')), 'paginação com só 5 resultados');
    await prof.fill('#busca-biblioteca', ''); await prof.dispatchEvent('#busca-biblioteca', 'input');
    // O aluno também vê em páginas
    await aluno.waitForFunction(() => documentosDaSala().length > 6, null, { timeout: 8000 });
    await aluno.click('#btn-sala-aula');
    await aluno.waitForSelector('#corpo-sala-aula .paginacao', { timeout: 3000 });
    // Agrupados pelo dia em que o professor enviou (não pelo mês)
    await aluno.waitForSelector('#corpo-sala-aula .titulo-grupo-documentos:text-is("Hoje")', { timeout: 3000 });
    const rotulos = await aluno.evaluate(() => {
      const d = (n) => { const x = new Date(); x.setDate(x.getDate() - n); return x; };
      return [rotuloDoDiaDoDocumento(d(1)), rotuloDoDiaDoDocumento(d(3))];
    });
    esperar(rotulos[0] === 'Ontem' && /-feira|sábado|domingo/.test(rotulos[1]) && /\d/.test(rotulos[1]), 'rótulos dos dias: ' + rotulos.join(' / '));
    esperar((await aluno.$$('#corpo-sala-aula .documento-aula')).length === 6, 'aluno vê mais de 6 por página');
    await aluno.click('#corpo-sala-aula .paginacao [aria-label="Próxima página"]');
    await aluno.waitForSelector('#corpo-sala-aula .paginacao:has-text("Página 2 de")', { timeout: 3000 });
    await aluno.click('#tela-sala-aula .btn-voltar-sala');
  });

  await caso('relatório do mês atual só libera no dia 1º do mês seguinte; o do mês passado abre', async () => {
    await prof.click('#btn-aba-alunos');
    const bloco = '.aluno-bloco:has(.item-aluno:has-text("Bia"))';
    if (!(await prof.$(`${bloco} .relatorio-mensal`))) await prof.click(`${bloco} .item-aluno`);
    const [atual, passado] = await prof.evaluate(() => mesesDoRelatorio().slice(0, 2));
    await prof.selectOption(`${bloco} .relatorio-mensal select`, atual);
    esperar(await prof.isDisabled(`${bloco} .btn-emitir-relatorio`), 'relatório do mês atual liberado');
    const libera = await prof.evaluate((m) => diaQueLibera(m), atual);
    esperar(libera.startsWith('01/'), `dia de liberar: ${libera}`);
    await prof.waitForSelector(`${bloco} .relatorio-mensal:has-text("libera em ${libera}")`, { timeout: 3000 });
    await prof.selectOption(`${bloco} .relatorio-mensal select`, passado);
    esperar(!(await prof.isDisabled(`${bloco} .btn-emitir-relatorio`)), 'relatório do mês passado bloqueado');
    const [aba] = await Promise.all([ctxP.waitForEvent('page', { timeout: 5000 }), prof.click(`${bloco} .btn-emitir-relatorio`)]);
    await aba.waitForSelector('h1:has-text("Relatório mensal")', { timeout: 8000 });
    esperar(/Bia/.test(await aba.textContent('body')), 'relatório sem o nome do aluno');
    await aba.close();
  });

  console.log('\nAgendamento');
  const dia = dataDaqui(3);
  const chaveMes = (n) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  await prof.evaluate(async ({ dia, proximoMes }) => {
    await db.collection('usuarios').doc(professorIdAtual).collection('configuracaoAgenda').doc('dados').set({
      duracaoAulaMinutos: 50, modalidades: ['online'], whatsapp: '', mesesLiberados: [proximoMes],
      disponibilidade: { seg: [{ inicio: '08:00', fim: '12:00' }] } });
    // Dia ajustado com períodos que se sobrepõem (manhã 09–12 e "tarde" 11–13)
    await db.collection('usuarios').doc(professorIdAtual).collection('agendaOverrides').doc(dia).set({
      fechado: false, modalidades: ['online'], blocos: [{ inicio: '09:00', fim: '12:00' }, { inicio: '10:40', fim: '13:00' }] });
  }, { dia, proximoMes: chaveMes(1) });

  async function horariosDoDia(p, dia) {
    await p.click('button:has-text("Agendar aula")');
    await p.waitForSelector('#modal-agendamento:not(.modal-oculto)', { timeout: 8000 });
    for (let i = 0; i < 3 && !(await p.$(`[data-calday="${dia}"]`)); i++) await p.click('#btn-cal-mes-proximo');
    await p.click(`[data-calday="${dia}"]`);
    await p.waitForFunction(() => !/Carregando/.test(document.getElementById('slots-agendamento').textContent), null, { timeout: 8000 });
    // Cada botão mostra a faixa "10:00 – 10:30"; aqui interessa o horário de início
    const hs = await p.$$eval('.btn-slot-horario', (bs) => bs.map((b) => b.textContent.split(' – ')[0].trim()));
    await p.keyboard.press('Escape'); await p.evaluate(() => fecharAgendamento());
    return hs;
  }

  await caso('horários livres não aparecem repetidos quando os períodos se sobrepõem', async () => {
    await aluno.reload(); await aluno.waitForSelector('#input-palavra-en');
    await aluno.waitForFunction(() => professorIdDoAluno, null, { timeout: 8000 }); // login carregado
    const hs = await horariosDoDia(aluno, dia);
    esperar(hs.length > 0, 'nenhum horário');
    esperar(new Set(hs).size === hs.length, 'repetidos: ' + hs.join(' '));
  });

  await caso('depois de mudar a duração da aula, não oferece horário que bate com aula já marcada', async () => {
    await aluno.evaluate(async (dia) => {
      await agendarAula(professorIdDoAluno, dia, '09:00', '09:50', 'online', auth.currentUser.uid, 'Bia', false, 'en');
    }, dia);
    await prof.evaluate(async () => {
      await db.collection('usuarios').doc(professorIdAtual).collection('configuracaoAgenda').doc('dados').update({ duracaoAulaMinutos: 30 });
    });
    const hs = await horariosDoDia(aluno, dia);
    esperar(!hs.includes('09:30') && !hs.includes('09:00'), 'ofereceu horário em conflito: ' + hs.join(' '));
    esperar(hs.includes('10:00'), 'sumiu horário livre 10:00: ' + hs.join(' '));
  });

  // Aluna nova só para o fluxo de agendamento (a Bia já tem aula marcada)
  const ctxGabi = await h.novoContexto(browser); const gabi = await h.novaPagina(ctxGabi);
  await h.cadastrar(gabi, { tipo: 'aluno', nome: 'Gabi', email: `gabi-${id}@t.com`, codigo });
  await gabi.waitForURL('**/dicionario.html', { timeout: 10000 }); await gabi.waitForSelector('#input-palavra-en'); await dormir(1500);

  async function abrirAgendamentoNoDia(p, dia) {
    await p.click('button:has-text("Agendar aula")');
    await p.waitForSelector('#modal-agendamento:not(.modal-oculto) .passos-agendamento', { timeout: 8000 });
    for (let i = 0; i < 3 && !(await p.$(`[data-calday="${dia}"]`)); i++) await p.click('#btn-cal-mes-proximo');
    await p.click(`[data-calday="${dia}"]`);
    await p.waitForSelector('.btn-slot-horario', { timeout: 8000 });
  }

  await caso('agendar pelo passo a passo: escolher o horário não marca; só "Confirmar agendamento" marca', async () => {
    await abrirAgendamentoNoDia(gabi, dia);
    esperar(await gabi.isDisabled('#btn-confirmar-agendamento'), 'dava pra confirmar sem escolher horário');
    await gabi.click('.btn-slot-horario:has-text("10:00")');
    await gabi.waitForSelector('.resumo-passo:has-text("às 10:00")', { timeout: 3000 });
    await dormir(800);
    esperar((await gabi.evaluate(() => aulasFuturasDoAluno().length)) === 0, 'marcou a aula só de escolher o horário');
    await gabi.click('#btn-confirmar-agendamento');
    await gabi.waitForSelector('.agendamento-sucesso:has-text("Aula confirmada")', { timeout: 8000 });
    await gabi.waitForFunction(() => aulasFuturasDoAluno().length === 1, null, { timeout: 5000 });
    await gabi.click('.acoes-sucesso button:has-text("Fechar")');
    await gabi.waitForSelector('#painel-minhas-aulas:not(.oculto) .cartao-aula:has-text("10:00")', { timeout: 5000 });
  });

  await caso('"trocar" volta para escolher outro dia e horário', async () => {
    await abrirAgendamentoNoDia(gabi, dia);
    await gabi.click('.btn-slot-horario >> nth=0');
    await gabi.click('.resumo-passo .link-trocar');
    await gabi.waitForSelector('#calendario-agendamento .cal-grid', { timeout: 3000 });
    esperar(!(await gabi.$('.resumo-passo')), 'resumo continuou');
    await gabi.keyboard.press('Escape');
  });

  await caso('mês que o professor não liberou fica bloqueado; depois de liberar, abre', async () => {
    const mesBloqueado = chaveMes(2);
    await gabi.click('button:has-text("Agendar aula")');
    await gabi.waitForSelector('#modal-agendamento:not(.modal-oculto) .cal-grid', { timeout: 8000 });
    await gabi.click('#btn-cal-mes-proximo'); await gabi.click('#btn-cal-mes-proximo');
    await gabi.waitForSelector('.aviso-mes-bloqueado', { timeout: 3000 });
    esperar(!(await gabi.$('[data-calday]')), 'mês bloqueado tem dia clicável');
    await gabi.keyboard.press('Escape');
    // Professor libera o mês pelas configurações da agenda
    await prof.click('#btn-aba-agenda');
    await prof.click('button:has-text("Configurar disponibilidade")');
    await prof.check(`.chk-mes-liberado[value="${mesBloqueado}"]`);
    await prof.click('#modal-config-agenda button:has-text("Salvar disponibilidade")');
    await prof.waitForSelector('#modal-config-agenda.modal-oculto', { state: 'attached', timeout: 5000 });
    await gabi.click('button:has-text("Agendar aula")');
    await gabi.waitForSelector('#modal-agendamento:not(.modal-oculto) .cal-grid', { timeout: 8000 });
    await gabi.click('#btn-cal-mes-proximo'); await gabi.click('#btn-cal-mes-proximo');
    await gabi.waitForSelector('[data-calday]', { timeout: 3000 });
    esperar(!(await gabi.$('.aviso-mes-bloqueado')), 'continuou bloqueado depois de liberar');
    await gabi.keyboard.press('Escape');
  });

  await caso('aluno com 3 aulas futuras não consegue marcar a quarta', async () => {
    await gabi.evaluate(async (dia) => {
      for (const h of ['12:00', '12:30']) {
        await agendarAula(professorIdDoAluno, dia, h, somarMinutos(h, 30), 'online', auth.currentUser.uid, 'Gabi', false, 'en');
      }
    }, dia);
    await gabi.waitForFunction(() => aulasFuturasDoAluno().length === 3, null, { timeout: 5000 });
    await abrirAgendamentoNoDia(gabi, dia);
    await gabi.click('.btn-slot-horario >> nth=0');
    await gabi.click('#btn-confirmar-agendamento');
    await gabi.waitForSelector('.erro-agendamento:has-text("3 aulas")', { timeout: 3000 });
    esperar((await gabi.evaluate(() => aulasFuturasDoAluno().length)) === 3, 'marcou a quarta aula');
    await gabi.keyboard.press('Escape');
  });

  await caso('professor vê a próxima aula em destaque e as aulas agrupadas por dia', async () => {
    await prof.click('#btn-aba-agenda');
    await prof.waitForSelector('.cartao-proxima-aula:has-text("Próxima aula")', { timeout: 8000 });
    await prof.waitForSelector('.cartao-proximas-aulas .cartao-aula:has-text("Gabi")', { timeout: 8000 });
    esperar((await prof.$$('.cartao-proximas-aulas .titulo-grupo-dia')).length >= 1, 'sem agrupamento por dia');
  });

  const pendente = '#confirmar-aulas .cartao-aula:has-text("00:00")';
  await caso('aula que já passou pede confirmação ("Foi realizada"); Desfazer volta a pedir', async () => {
    await aluno.evaluate(async () => {
      const hoje = dataDeHojeISO();
      await agendarAula(professorIdDoAluno, hoje, '00:00', '00:30', 'online', auth.currentUser.uid, 'Bia', false, 'en');
    });
    await prof.waitForSelector(pendente, { timeout: 8000 });
    await prof.click(`${pendente} button:has-text("Foi realizada")`);
    const concluida = '.cartao-proximas-aulas .aula-concluida:has-text("00:00")';
    await prof.waitForSelector(concluida, { timeout: 5000 });
    await prof.click(`${concluida} button:has-text("Desfazer")`);
    await prof.waitForSelector(pendente, { timeout: 5000 });
  });

  await caso('"Não foi realizada" dá 1 reposição ao aluno e avisa no sino', async () => {
    const saldo = () => prof.evaluate(() => { const a = aulasCache.find((x) => x.horaInicio === '00:00' && x.data === dataDeHojeISO()); return creditosDoAluno(a.alunoId, idiomaValido(a.idioma)).saldo; });
    const antes = await saldo();
    prof.ultimoDialogo = null;
    await prof.click(`${pendente} button:has-text("Não foi realizada")`);
    await prof.waitForSelector(pendente, { state: 'detached', timeout: 5000 });
    esperar(prof.ultimoDialogo && /reposição/.test(prof.ultimoDialogo), 'não pediu confirmação');
    await dormir(800);
    const duracao = await prof.evaluate(() => duracaoDaAula(aulasCache.find((x) => x.horaInicio === '00:00' && x.data === dataDeHojeISO())));
    esperar((await saldo()) === antes + duracao, `saldo não aumentou a duração da aula (${antes} -> ${await saldo()}, aula de ${duracao} min)`);
    await aluno.waitForFunction(() => notificacoesCache.some((n) => n.tipo === 'aula-nao-realizada'), null, { timeout: 5000 });
  });
  await ctxGabi.close();

  console.log('\nAlunos sem app (aulas marcadas pelo professor)');
  await caso('aluno sem app gera lembrete até o professor marcar a aula', async () => {
    await prof.click('#btn-aba-alunos');
    await prof.fill('#input-nome-sem-app', 'Seu Zé');
    await prof.fill('#input-telefone-sem-app', '11 98888-7777');
    await prof.click('.secao-alunos-sem-app button:has-text("Adicionar aluno")');
    await prof.waitForSelector('.cartao-aluno-sem-app:has-text("Seu Zé"):has-text("Nenhuma aula marcada")', { timeout: 5000 });
    await prof.click('#btn-aba-agenda');
    const lembrete = '#lembretes-sem-app .cartao-aula:has-text("Seu Zé")';
    await prof.waitForSelector(lembrete, { timeout: 5000 });
    await prof.click(`${lembrete} button:has-text("Marcar aula")`);
    esperar((await prof.$eval('#marcar-aluno', (e) => e.options[e.selectedIndex].text)) === 'Seu Zé', 'aluno não veio escolhido');
    await prof.fill('#marcar-data', dataDaqui(5));
    await prof.click('#btn-outro-horario');
    await prof.fill('#marcar-hora', '15:00');
    await prof.click('#modal-marcar-aula button:has-text("Marcar aula")');
    await prof.waitForSelector('#modal-marcar-aula.modal-oculto', { state: 'attached', timeout: 5000 });
    await prof.waitForSelector(lembrete, { state: 'detached', timeout: 5000 });
    const aula = await prof.evaluate(() => aulasCache.find((a) => a.alunoNome === 'Seu Zé'));
    esperar(aula && aula.status === 'agendada' && aula.horaInicio === '15:00', 'aula não foi criada');
  });

  await caso('professor não marca aula por cima de outra', async () => {
    await prof.evaluate(() => abrirMarcarAula(alunosSemAppCache[0].id));
    await prof.fill('#marcar-data', dataDaqui(5));
    await prof.click('#btn-outro-horario');
    await prof.fill('#marcar-hora', '15:20');
    await prof.click('#modal-marcar-aula button:has-text("Marcar aula")');
    await prof.waitForFunction(() => /bate com a aula/.test(document.getElementById('status-marcar-aula').textContent), null, { timeout: 3000 });
    await prof.click('#modal-marcar-aula .btn-fechar-modal');
  });

  await caso('professor marca pelos horários livres, iguais aos do aluno (em faixa "início – fim")', async () => {
    await prof.evaluate(() => abrirMarcarAula(alunosSemAppCache[0].id));
    // Um dia de atendimento mais adiante, longe dos dias usados pelos outros testes
    const diaLivre = await prof.evaluate(() => {
      for (let i = 20; i < 60; i++) {
        const d = new Date(); d.setDate(d.getDate() + i);
        const iso = chaveDataISO(d);
        if (horariosLivresDoDia(iso).length) return iso;
      }
    });
    esperar(diaLivre, 'nenhum dia de atendimento nos próximos 2 meses');
    await prof.fill('#marcar-data', diaLivre);
    await prof.dispatchEvent('#marcar-data', 'change');
    const esperados = await prof.evaluate((d) => horariosLivresDoDia(d), diaLivre);
    esperar(esperados.length > 0, 'nenhum horário livre no dia de teste');
    await prof.waitForSelector('#marcar-slots .btn-slot-horario', { timeout: 3000 });
    const botoes = await prof.$$eval('#marcar-slots .btn-slot-horario', (bs) => bs.map((b) => b.textContent.trim()));
    esperar(botoes.length === esperados.length && / – /.test(botoes[0]), 'horários: ' + botoes.join(', '));
    await prof.click('#marcar-slots .btn-slot-horario >> nth=0');
    await prof.click('#modal-marcar-aula button:has-text("Marcar aula")');
    await prof.waitForSelector('#modal-marcar-aula.modal-oculto', { state: 'attached', timeout: 5000 });
    const criada = await prof.evaluate(({ d, h }) => aulasCache.find((a) => a.alunoNome === 'Seu Zé' && a.data === d && a.horaInicio === h), { d: diaLivre, h: esperados[0] });
    esperar(criada && criada.horaFim, 'aula não foi criada no horário escolhido');
  });

  await caso('aluno sem WhatsApp também pode ser cadastrado (e o formulário não oferece WhatsApp para ele)', async () => {
    await prof.click('#btn-aba-alunos');
    await prof.fill('#input-nome-sem-app', 'Dona Rosa');
    await prof.fill('#input-telefone-sem-app', '');
    await prof.click('.secao-alunos-sem-app button:has-text("Adicionar aluno")');
    await prof.waitForSelector('.cartao-aluno-sem-app:has-text("Dona Rosa")', { timeout: 5000 });
    const rosa = await prof.evaluate(() => alunosSemAppCache.find((a) => a.nome === 'Dona Rosa'));
    esperar(rosa && rosa.telefone === '', 'cadastro sem telefone não foi gravado');
    await prof.evaluate((id) => abrirMarcarAula(id), rosa.id);
    esperar(await prof.isHidden('#marcar-whatsapp-wrap'), 'ofereceu WhatsApp para aluno sem telefone');
    await prof.evaluate(() => abrirMarcarAula(alunosSemAppCache.find((a) => a.nome === 'Seu Zé').id));
    esperar(await prof.isVisible('#marcar-whatsapp-wrap') && await prof.isChecked('#marcar-whatsapp'), 'não ofereceu WhatsApp para aluno com telefone');
    await prof.click('#modal-marcar-aula .btn-fechar-modal');
    // Remove de novo: sem aula marcada, ela somaria um lembrete aos contadores dos próximos testes
    await prof.evaluate((id) => removerAlunoSemApp(id), rosa.id);
    await prof.waitForSelector('.cartao-aluno-sem-app:has-text("Dona Rosa")', { state: 'detached', timeout: 5000 });
  });

  await caso('professor registra uma aula que já aconteceu (horário que já passou): entra como realizada', async () => {
    const ze = await prof.evaluate(() => alunosSemAppCache.find((a) => a.nome === 'Seu Zé').id);
    await prof.evaluate((id) => abrirMarcarAula(id), ze);
    // Um dia de atendimento que já passou: os horários aparecem (antes sumiam)
    const diaPassado = await prof.evaluate(() => {
      for (let i = 1; i < 15; i++) {
        const d = new Date(); d.setDate(d.getDate() - i);
        const iso = chaveDataISO(d);
        if (horariosLivresDoDia(iso).length) return iso;
      }
    });
    esperar(diaPassado, 'nenhum dia de atendimento nas últimas 2 semanas');
    // Aberto já no dia (como "Marcar aula neste dia"), os horários aparecem sem trocar o dia
    await prof.click('#modal-marcar-aula .btn-fechar-modal');
    await prof.evaluate(({ id, d }) => abrirMarcarAula(id, d), { id: ze, d: diaPassado });
    await prof.waitForSelector('#marcar-slots .btn-slot-horario.slot-passado', { timeout: 3000 });
    const hora = (await prof.textContent('#marcar-slots .btn-slot-horario >> nth=0')).split(' – ')[0].trim();
    const popups = [];
    ctxP.on('page', (pg) => popups.push(pg));
    await prof.click('#marcar-slots .btn-slot-horario >> nth=0');
    await prof.click('#modal-marcar-aula button:has-text("Marcar aula")');
    await prof.waitForSelector('#modal-marcar-aula.modal-oculto', { state: 'attached', timeout: 5000 });
    await prof.waitForFunction(({ d, h }) => aulasCache.some((a) => a.data === d && a.horaInicio === h && a.status === 'concluida'), { d: diaPassado, h: hora }, { timeout: 5000 });
    esperar(popups.length === 0, 'abriu o WhatsApp para uma aula que já aconteceu');
    // Não fica pedindo confirmação: já entrou como realizada
    esperar(!(await prof.$(`#confirmar-aulas .cartao-aula:has-text("Seu Zé")`)), 'a aula registrada caiu em "aulas para confirmar"');

    // No dia que passou, só aparecem horários sem agendamento nenhum: nem a aula
    // registrada, nem uma cancelada, nem uma "não realizada"
    const [h2, h3] = await prof.evaluate((d) => horariosLivresDoDia(d).slice(0, 2), diaPassado);
    esperar(h2 && h3, 'o dia de teste não tem horários suficientes');
    await prof.evaluate(async ({ d, h2, h3, ze }) => {
      for (const [h, st] of [[h2, 'cancelada'], [h3, 'nao-realizada']]) {
        const id = await agendarAula(professorIdAtual, d, h, somarMinutos(h, 50), 'online', ze, 'Seu Zé', false, 'en', 'agendada');
        await db.collection('aulas').doc(id).update({ status: st });
      }
    }, { d: diaPassado, h2, h3, ze });
    await prof.waitForFunction(({ d, h2, h3 }) => aulasCache.filter((a) => a.data === d && [h2, h3].includes(a.horaInicio)).length === 2, { d: diaPassado, h2, h3 }, { timeout: 5000 });
    await prof.evaluate((id) => abrirMarcarAula(id), ze);
    await prof.fill('#marcar-data', diaPassado);
    await prof.dispatchEvent('#marcar-data', 'change');
    const mostrados = await prof.$$eval('#marcar-slots .btn-slot-horario', (bs) => bs.map((b) => b.textContent.split(' – ')[0].trim()));
    esperar(![hora, h2, h3].some((h) => mostrados.includes(h)), `mostrou horário que já teve agendamento: ${mostrados.join(', ')}`);
    // "Outro horário" no mesmo horário de uma aula cancelada também é recusado
    await prof.click('#btn-outro-horario');
    await prof.fill('#marcar-hora', h2);
    await prof.click('#modal-marcar-aula button:has-text("Marcar aula")');
    await prof.waitForFunction(() => /já houve um agendamento/.test(document.getElementById('status-marcar-aula').textContent), null, { timeout: 3000 });
    await prof.click('#modal-marcar-aula .btn-fechar-modal');
  });

  await caso('aula registrada durante o horário fica "em andamento" e é concluída no fim', async () => {
    const agora = new Date();
    if (agora.getHours() * 60 + agora.getMinutes() < 20) return; // logo depois da meia-noite não há "10 min atrás" hoje
    const inicio = new Date(agora.getTime() - 10 * 60000);
    const hora = `${String(inicio.getHours()).padStart(2, '0')}:${String(inicio.getMinutes()).padStart(2, '0')}`;
    const hoje = dataDaqui(0);
    await prof.evaluate(() => abrirMarcarAula(alunosSemAppCache.find((a) => a.nome === 'Seu Zé').id));
    await prof.fill('#marcar-data', hoje);
    await prof.dispatchEvent('#marcar-data', 'change');
    await prof.click('#btn-outro-horario');
    await prof.fill('#marcar-hora', hora);
    await prof.click('#modal-marcar-aula button:has-text("Marcar aula")');
    await prof.waitForSelector('#modal-marcar-aula.modal-oculto', { state: 'attached', timeout: 5000 });
    const aula = await prof.waitForFunction(({ d, h }) => aulasCache.find((a) => a.data === d && a.horaInicio === h && a.concluirAoTerminar), { d: hoje, h: hora }, { timeout: 5000 }).then((x) => x.jsonValue());
    esperar(aula.status === 'agendada', 'a aula em andamento entrou como ' + aula.status);
    esperar(await prof.evaluate((id) => statusExibido(aulasCache.find((a) => a.id === id)), aula.id) === 'em-andamento', 'não aparece em andamento');
    await prof.waitForSelector(`#painel-hoje-professor .cartao-aula:has-text("${hora}") .badge-status-em-andamento`, { timeout: 3000 });
    esperar(!(await prof.$(`#confirmar-aulas .cartao-aula:has-text("${hora}")`)), 'pediu confirmação de uma aula em andamento');
    // O horário acaba: vira concluída sozinha, sem pedir "Foi realizada?"
    await prof.evaluate(async (id) => {
      const fim = new Date(Date.now() - 60000);
      await db.collection('aulas').doc(id).update({ horaFim: `${String(fim.getHours()).padStart(2, '0')}:${String(fim.getMinutes()).padStart(2, '0')}` });
    }, aula.id);
    await prof.waitForFunction((id) => { renderizarHojeProfessor(); return aulasCache.find((a) => a.id === id).status === 'concluida'; }, aula.id, { timeout: 8000, polling: 500 });
    esperar(!(await prof.$(`#confirmar-aulas .cartao-aula:has-text("${hora}")`)), 'a aula concluída sozinha caiu em "para confirmar"');
  });

  await caso('professor edita uma aula: 10–11 vira 10–12; mudar o início remarca a aula', async () => {
    const dia = dataDaqui(15);
    const aulaId = await prof.evaluate(async (d) => {
      const ze = alunosSemAppCache.find((a) => a.nome === 'Seu Zé');
      return agendarAula(professorIdAtual, d, '10:00', '11:00', 'online', ze.id, ze.nome, false, 'en', 'agendada');
    }, dia);
    await prof.waitForFunction((id) => aulasCache.some((a) => a.id === id), aulaId, { timeout: 5000 });
    await prof.evaluate((id) => abrirEditarAula(id), aulaId);
    await prof.waitForSelector('#modal-editar-aula:not(.modal-oculto)', { timeout: 3000 });
    await prof.fill('#editar-fim', '12:00');
    await prof.waitForSelector('#duracao-editar-aula:has-text("2h")', { timeout: 3000 });
    await prof.click('#btn-salvar-edicao-aula');
    await prof.waitForSelector('#modal-editar-aula.modal-oculto', { state: 'attached', timeout: 5000 });
    await prof.waitForFunction((id) => aulasCache.find((a) => a.id === id).horaFim === '12:00', aulaId, { timeout: 5000 });
    // Término antes do início é recusado
    await prof.evaluate((id) => abrirEditarAula(id), aulaId);
    await prof.fill('#editar-fim', '09:00');
    await prof.click('#btn-salvar-edicao-aula');
    await prof.waitForSelector('#status-editar-aula:has-text("término precisa ser depois")', { timeout: 3000 });
    // Novo início: a aula vai para as 13:00 e a antiga sai de cena (sem contar como cancelada)
    await prof.fill('#editar-inicio', '13:00');
    await prof.fill('#editar-fim', '14:30');
    await prof.click('#btn-salvar-edicao-aula');
    await prof.waitForSelector('#modal-editar-aula.modal-oculto', { state: 'attached', timeout: 5000 });
    const r = await prof.waitForFunction(({ id, d }) => {
      const antiga = aulasCache.find((a) => a.id === id);
      const nova = aulasCache.find((a) => a.data === d && a.horaInicio === '13:00');
      return antiga && nova && antiga.remarcadaPara === nova.id && { antiga: antiga.status, nova: nova.status, fim: nova.horaFim };
    }, { id: aulaId, d: dia }, { timeout: 5000 }).then((x) => x.jsonValue());
    esperar(r.antiga === 'cancelada' && r.nova === 'agendada' && r.fim === '14:30', 'remarcação errada: ' + JSON.stringify(r));
    esperar(await prof.evaluate((d) => aulasQueOcupam(d, '10:00').every((a) => a.horaInicio !== '10:00'), dia), 'o horário antigo continuou ocupado');
  });

  await caso('Editar: aula concluída vira "não foi realizada" (ganha reposição) ou é cancelada', async () => {
    const ze = await prof.evaluate(() => alunosSemAppCache.find((a) => a.nome === 'Seu Zé').id);
    const dia = dataDaqui(-3);
    const ids = await prof.evaluate(async ({ d, ze }) => {
      const ids = [];
      for (const h of ['05:10', '05:40']) {
        const id = await agendarAula(professorIdAtual, d, h, somarMinutos(h, 20), 'online', ze, 'Seu Zé', false, 'en', 'agendada');
        await db.collection('aulas').doc(id).update({ status: 'concluida' });
        ids.push(id);
      }
      return ids;
    }, { d: dia, ze });
    await prof.waitForFunction((ids) => ids.every((id) => (aulasCache.find((a) => a.id === id) || {}).status === 'concluida'), ids, { timeout: 5000 });
    const saldoAntes = await prof.evaluate((ze) => creditosDoAluno(ze, 'en').saldo, ze);
    // 1ª: não foi realizada
    await prof.evaluate((id) => abrirEditarAula(id), ids[0]);
    await prof.waitForSelector('#modal-editar-aula .situacao-editar-aula:has-text("Concluída")', { timeout: 3000 });
    esperar(!(await prof.$('#modal-editar-aula button:text-is("Foi realizada")')), 'aula concluída oferece "Foi realizada"');
    await prof.click('#modal-editar-aula button:has-text("Não foi realizada")');
    await prof.waitForFunction((id) => aulasCache.find((a) => a.id === id).status === 'nao-realizada', ids[0], { timeout: 5000 });
    await prof.waitForFunction(({ ze, n }) => creditosDoAluno(ze, 'en').saldo === n + 20, { ze, n: saldoAntes }, { timeout: 5000 });
    // Volta a "foi realizada" pela edição: a reposição dada sai
    await prof.evaluate((id) => abrirEditarAula(id), ids[0]);
    await prof.click('#modal-editar-aula button:text-is("Foi realizada")');
    await prof.waitForFunction((id) => aulasCache.find((a) => a.id === id).status === 'concluida', ids[0], { timeout: 5000 });
    await prof.waitForFunction(({ ze, n }) => creditosDoAluno(ze, 'en').saldo === n, { ze, n: saldoAntes }, { timeout: 5000 });
    // 2ª: cancelar uma aula já concluída
    await prof.evaluate((id) => abrirEditarAula(id), ids[1]);
    await prof.click('#modal-editar-aula button:has-text("Cancelar aula")');
    await prof.click('#btn-confirmar-whatsapp');
    await prof.waitForFunction((id) => aulasCache.find((a) => a.id === id).status === 'cancelada', ids[1], { timeout: 5000 });
    await prof.click('#btn-fechar-confirmar-whatsapp').catch(() => {});
  });

  await caso('calendário volta para os meses anteriores e mostra as aulas dadas', async () => {
    const ze = await prof.evaluate(() => alunosSemAppCache.find((a) => a.nome === 'Seu Zé').id);
    const dia = dataDaqui(-40);
    await prof.evaluate(async ({ d, ze }) => {
      const id = await agendarAula(professorIdAtual, d, '07:10', '08:00', 'online', ze, 'Seu Zé', false, 'en', 'agendada');
      await db.collection('aulas').doc(id).update({ status: 'concluida' });
    }, { d: dia, ze });
    await prof.click('#btn-aba-agenda');
    for (let i = 0; i < 3 && !(await prof.$(`[data-calday="${dia}"]`)); i++) {
      esperar(!(await prof.isDisabled('#btn-cal-prof-anterior')), 'botão de mês anterior desativado');
      await prof.click('#btn-cal-prof-anterior');
    }
    await prof.waitForSelector(`[data-calday="${dia}"].has-appts .cal-dot`, { timeout: 5000 });
    await prof.click(`[data-calday="${dia}"]`);
    await prof.waitForSelector('#lista-aulas-dia-professor .cartao-aula:has-text("Seu Zé"):has-text("Concluída")', { timeout: 3000 });
    // O relatório do mês dessa aula (já terminado) mostra a aula
    await prof.click('#btn-aba-alunos');
    const card = '.cartao-aluno-sem-app:has-text("Seu Zé")';
    await prof.selectOption(`${card} .relatorio-mensal select`, dia.slice(0, 7));
    const [rel] = await Promise.all([ctxP.waitForEvent('page', { timeout: 5000 }), prof.click(`${card} .btn-emitir-relatorio`)]);
    await rel.waitForSelector(`td:has-text("${dia.split('-').reverse().join('/')}")`, { timeout: 8000 });
    esperar(/Concluída/.test(await rel.textContent('table')), 'relatório sem a aula concluída');
    await rel.close();
    await prof.click('#btn-aba-agenda');
    await prof.click('#btn-cal-prof-hoje');
    await prof.waitForSelector(`[data-calday="${dataDaqui(0)}"]`, { timeout: 3000 });
    esperar(!(await prof.$('#btn-cal-prof-hoje')), '"voltar para hoje" continua no mês atual');
  });

  await caso('professor marca aula para aluno com WhatsApp: abre a confirmação pronta para o aluno', async () => {
    await prof.evaluate(() => abrirMarcarAula(alunosSemAppCache.find((a) => a.nome === 'Seu Zé').id));
    await prof.fill('#marcar-data', dataDaqui(6));
    await prof.click('#btn-outro-horario');
    await prof.fill('#marcar-hora', '16:00');
    const [aba] = await Promise.all([
      ctxP.waitForEvent('page', { timeout: 5000 }),
      prof.click('#modal-marcar-aula button:has-text("Marcar aula")')
    ]);
    await aba.waitForURL(/wa\.me/, { timeout: 5000 });
    const url = decodeURIComponent(aba.url());
    esperar(url.includes('wa.me/5511988887777') && url.includes('16:00'), 'link do WhatsApp errado: ' + url);
    await aba.close();
  });

  console.log('\nPlano do aluno (aulas por semana e reposições)');
  const ctxHugo = await h.novoContexto(browser); const hugo = await h.novaPagina(ctxHugo);
  await h.cadastrar(hugo, { tipo: 'aluno', nome: 'Hugo', email: `hugo-${id}@t.com`, codigo });
  await hugo.waitForURL('**/dicionario.html', { timeout: 10000 }); await hugo.waitForSelector('#input-palavra-en'); await dormir(1500);
  const blocoHugo = '.aluno-bloco:has(.item-aluno:has-text("Hugo"))';
  const saldoNoPainel = () => prof.textContent(`${blocoHugo} .saldo-reposicoes`);

  async function confirmarPrimeiroHorario(p) {
    await abrirAgendamentoNoDia(p, dia);
    await p.click('.btn-slot-horario >> nth=0');
    await p.waitForSelector('.resumo-passo', { timeout: 3000 });
  }

  await caso('professor define 1 aula por semana no painel do aluno', async () => {
    await prof.click('#btn-aba-alunos');
    await prof.click(`${blocoHugo} .item-aluno`);
    await prof.selectOption(`${blocoHugo} .plano-aluno select`, '1');
    await hugo.waitForFunction(async () => {
      const p = (await db.collection('usuarios').doc(auth.currentUser.uid).get()).data().plano;
      return p && p.aulasPorSemana === 1;
    }, null, { timeout: 5000 });
    esperar((await saldoNoPainel()).trim() === '0 min', 'saldo inicial diferente de 0');
  });

  const contadorSino = async (p) => (await p.isVisible('#contador-notificacoes')) ? (await p.textContent('#contador-notificacoes')).trim() : '0';

  await caso('com a semana cheia e sem crédito, a aula vira pedido de reposição (horário reservado)', async () => {
    await confirmarPrimeiroHorario(hugo);
    await hugo.click('#btn-confirmar-agendamento');
    await hugo.waitForSelector('.agendamento-sucesso:has-text("Aula confirmada")', { timeout: 8000 });
    await hugo.keyboard.press('Escape');
    await confirmarPrimeiroHorario(hugo);
    esperar(await hugo.isChecked('#chk-reposicao'), 'com a semana cheia, deveria virar reposição');
    await hugo.waitForSelector('.aviso-pedido', { timeout: 3000 });
    await hugo.click('#btn-confirmar-agendamento:has-text("Pedir reposição ao professor")');
    await hugo.waitForSelector('.agendamento-sucesso:has-text("Pedido de reposição enviado")', { timeout: 8000 });
    await hugo.keyboard.press('Escape');
    await hugo.waitForSelector('#painel-minhas-aulas .cartao-aula:has-text("Aguardando aprovação")', { timeout: 5000 });
    const pedido = await hugo.evaluate(() => minhasAulasCache.find((a) => a.status === 'pendente'));
    esperar(pedido && pedido.reposicao === true, 'pedido não gravado como reposição pendente');
  });

  await caso('professor recebe no sino a aula marcada e o pedido de reposição do aluno', async () => {
    await prof.waitForFunction(() => notificacoesProfessorCache.some((n) => n.tipo === 'aluno-pediu-reposicao'), null, { timeout: 5000 });
    // Outros alunos dos testes anteriores também avisaram: o sino conta todas as não lidas
    const naoLidas = await prof.evaluate(() => notificacoesProfessorCache.filter((n) => !n.lida).length);
    esperar(naoLidas >= 2 && (await contadorSino(prof)) === (naoLidas > 9 ? '9+' : String(naoLidas)), `sino do professor: ${await contadorSino(prof)} (não lidas: ${naoLidas})`);
    await prof.click('#btn-notificacoes');
    await prof.waitForSelector('#modal-notificacoes .item-notificacao:has-text("Hugo marcou uma aula")', { timeout: 3000 });
    await prof.waitForSelector('#modal-notificacoes .item-notificacao:has-text("Hugo pediu uma reposição")', { timeout: 3000 });
    await prof.waitForFunction(() => notificacoesProfessorCache.every((n) => n.lida), null, { timeout: 5000 });
    await prof.keyboard.press('Escape');
    esperar((await contadorSino(prof)) === '0', 'abrir não marcou como lidas');
  });

  await caso('professor vê o pedido em destaque (com contador) e aprova; o aluno é notificado', async () => {
    await prof.click('#btn-aba-agenda');
    await prof.waitForSelector('#pedidos-reposicao .cartao-aula:has-text("Hugo")', { timeout: 8000 });
    esperar((await prof.textContent('#btn-aba-agenda .contador-pedidos')).trim() === '1', 'sem contador de pedidos na aba Agenda');
    await prof.click('#pedidos-reposicao button:has-text("Aprovar")');
    await prof.waitForSelector('#pedidos-reposicao', { state: 'detached', timeout: 5000 });
    await hugo.waitForSelector('#painel-minhas-aulas .cartao-aula:has-text("Reposição"):not(:has-text("Aguardando"))', { timeout: 5000 });
    await hugo.waitForFunction(() => notificacoesCache.some((n) => n.tipo === 'reposicao-aprovada'), null, { timeout: 5000 });
    esperar((await contadorSino(hugo)) === '1', 'sino sem a notificação');
    await hugo.click('#btn-notificacoes');
    await hugo.waitForSelector('.item-notificacao:has-text("foi aprovado")', { timeout: 3000 });
    await hugo.waitForFunction(() => notificacoesCache.every((n) => n.lida), null, { timeout: 5000 });
    await hugo.keyboard.press('Escape');
    esperar((await contadorSino(hugo)) === '0', 'abrir não marcou como lida');
    // aprovar conta como 1 crédito concedido e usado: o saldo continua 0
    await prof.click('#btn-aba-alunos');
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("0 min")`, { timeout: 5000 });
  });

  await caso('professor dá 1 reposição (+) e o aluno marca a aula extra usando o crédito', async () => {
    await prof.click(`${blocoHugo} button[aria-label="Dar 1 hora de reposição"]`);
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("1h")`, { timeout: 5000 });
    await hugo.waitForFunction(() => notificacoesCache.some((n) => n.tipo === 'credito-reposicao' && !n.lida), null, { timeout: 5000 });
    esperar((await contadorSino(hugo)) === '1', 'aluno não foi notificado do crédito');
    await confirmarPrimeiroHorario(hugo);
    await hugo.waitForSelector('.plano-agendamento:has-text("Reposição: 1 crédito (1h)")', { timeout: 3000 });
    esperar(await hugo.isChecked('#chk-reposicao'), 'não usou a reposição automaticamente com a semana cheia');
    await hugo.click('#btn-confirmar-agendamento');
    await hugo.waitForSelector('.agendamento-sucesso:has-text("Reposição")', { timeout: 8000 });
    await hugo.keyboard.press('Escape');
    // A reposição desconta a duração da aula (aqui, menor que 1 hora): sobra o resto
    const resto = await prof.evaluate(() => { const id = alunosCache.find((a) => a.nome === 'Hugo').id;
      const aula = aulasCache.find((a) => a.alunoId === id && a.reposicao && a.status === 'agendada');
      return aula ? formatarMinutos(60 - duracaoDaAula(aula)) : null; });
    esperar(resto, 'a reposição marcada não apareceu para o professor');
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("${resto}")`, { timeout: 5000 });
  });

  await caso('cancelar a aula de reposição devolve o crédito', async () => {
    const repo = await hugo.evaluate(() => minhasAulasCache.find((a) => a.reposicao && a.status === 'agendada').id);
    await hugo.evaluate((id) => cancelarMinhaAula(id), repo);
    await hugo.click('#btn-confirmar-whatsapp');
    await hugo.waitForSelector('#modal-confirmar-whatsapp:has-text("Cancelado")', { timeout: 5000 });
    await hugo.click('#btn-fechar-confirmar-whatsapp');
    await hugo.waitForFunction(() => situacaoDoPlano(null).saldo === 60, null, { timeout: 5000 });
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("1h")`, { timeout: 5000 });
    await prof.waitForFunction(() => notificacoesProfessorCache.some((n) => n.tipo === 'aluno-cancelou-aula' && /Hugo cancelou a reposição/.test(n.texto)), null, { timeout: 5000 });
  });

  await caso('professor tira o crédito (−) e o saldo não fica negativo', async () => {
    await prof.click(`${blocoHugo} button[aria-label="Tirar 1 hora de reposição"]`);
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("0 min")`, { timeout: 5000 });
    esperar(await prof.isDisabled(`${blocoHugo} button[aria-label="Tirar 1 hora de reposição"]`), '"−1h" continua ativo com saldo 0');
  });
  await caso('reposição em minutos: o professor dá 3h e desconta 15 min de uma aula esticada', async () => {
    for (let i = 0; i < 3; i++) await prof.click(`${blocoHugo} button[aria-label="Dar 1 hora de reposição"]`);
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("3h")`, { timeout: 5000 });
    await prof.fill(`${blocoHugo} .minutos-reposicao input`, '15');
    await prof.click(`${blocoHugo} .minutos-reposicao button:has-text("Descontar")`);
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("2h45")`, { timeout: 5000 });
    // O campo é limpo quando a gravação termina (o saldo novo pode aparecer um instante antes)
    let limpo = false;
    for (let i = 0; i < 25 && !limpo; i++) { limpo = (await prof.inputValue(`${blocoHugo} .minutos-reposicao input`)) === ''; if (!limpo) await dormir(200); }
    esperar(limpo, 'o campo de minutos não foi limpo');
    await hugo.waitForFunction(() => notificacoesCache.some((n) => /descontados 15 min.*2 créditos \(2h45\)/.test(n.texto)), null, { timeout: 5000 });
    await prof.waitForSelector(`${blocoHugo} .creditos-reposicao:has-text("2 créditos · faltam 15 min")`, { timeout: 3000 });
    const plano = await hugo.evaluate(async () => (await db.collection('usuarios').doc(auth.currentUser.uid).get()).data().plano);
    // Gravado em minutos (o concedido inclui os minutos das reposições já usadas)
    esperar(Object.values(plano.porIdioma).some((p) => Number.isInteger(p.minutosReposicao) && p.minutosReposicao >= 165), 'minutos não gravados no plano');
    // Com 45 min (menos de 1 crédito), a reposição do aluno vira pedido
    await prof.fill(`${blocoHugo} .minutos-reposicao input`, '120');
    await prof.click(`${blocoHugo} .minutos-reposicao button:has-text("Descontar")`);
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("45 min")`, { timeout: 5000 });
    await confirmarPrimeiroHorario(hugo);
    await hugo.check('#chk-reposicao').catch(() => {});
    await hugo.waitForSelector('.aviso-pedido:has-text("faltam 15 min")', { timeout: 3000 });
    esperar(await hugo.$('#btn-confirmar-agendamento:has-text("Pedir reposição")'), 'com 45 min a reposição não virou pedido');
    await hugo.keyboard.press('Escape');
    // Volta ao zero para os próximos testes
    await prof.fill(`${blocoHugo} .minutos-reposicao input`, '45');
    await prof.click(`${blocoHugo} .minutos-reposicao button:has-text("Descontar")`);
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("0 min")`, { timeout: 5000 });
  });

  await caso('professor marca uma reposição com duração própria (1h20): desconta 80 min', async () => {
    const hugoId = await prof.evaluate(() => alunosCache.find((a) => a.nome === 'Hugo').id);
    for (let i = 0; i < 2; i++) await prof.click(`${blocoHugo} button[aria-label="Dar 1 hora de reposição"]`);
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("2h")`, { timeout: 5000 });
    await prof.evaluate((id) => abrirMarcarAula(id), hugoId);
    await prof.fill('#marcar-data', dataDaqui(12));
    await prof.click('#btn-outro-horario');
    await prof.fill('#marcar-hora', '19:00');
    await prof.fill('#marcar-duracao', '80');
    esperar(await prof.isVisible('#marcar-reposicao-wrap'), 'não ofereceu a reposição');
    await prof.check('#marcar-reposicao');
    await prof.uncheck('#marcar-whatsapp').catch(() => {});
    await prof.click('#modal-marcar-aula button:has-text("Marcar aula")');
    await prof.waitForSelector('#modal-marcar-aula.modal-oculto', { state: 'attached', timeout: 5000 });
    const aula = await prof.waitForFunction((id) => aulasCache.find((a) => a.alunoId === id && a.horaInicio === '19:00' && a.reposicao), hugoId, { timeout: 5000 }).then((x) => x.jsonValue());
    esperar(aula.horaFim === '20:20', 'a aula não ficou com 1h20: ' + aula.horaFim);
    await prof.click('#btn-aba-alunos');
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("40 min")`, { timeout: 5000 });
    // Cancelada, os 80 min voltam
    await prof.evaluate((id) => db.collection('aulas').doc(id).update({ status: 'cancelada', canceladoPor: 'professor' }), aula.id);
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("2h")`, { timeout: 5000 });
    await prof.fill(`${blocoHugo} .minutos-reposicao input`, '120');
    await prof.click(`${blocoHugo} .minutos-reposicao button:has-text("Descontar")`);
    await prof.waitForSelector(`${blocoHugo} .saldo-reposicoes:text-is("0 min")`, { timeout: 5000 });
  });

  await caso('professor recusa um pedido: o horário é liberado e o aluno é notificado', async () => {
    await confirmarPrimeiroHorario(hugo);
    const horario = (await hugo.textContent('.resumo-passo span')).split(' às ')[1].trim();
    await hugo.click('#btn-confirmar-agendamento:has-text("Pedir reposição ao professor")');
    await hugo.waitForSelector('.agendamento-sucesso', { timeout: 8000 });
    await hugo.keyboard.press('Escape');
    await prof.click('#btn-aba-agenda');
    await prof.click('#pedidos-reposicao button:has-text("Recusar")');
    await prof.waitForSelector('#pedidos-reposicao', { state: 'detached', timeout: 5000 });
    await hugo.waitForFunction(() => notificacoesCache.some((n) => n.tipo === 'reposicao-recusada'), null, { timeout: 5000 });
    // o horário volta a aparecer como livre
    await abrirAgendamentoNoDia(hugo, dia);
    esperar(await hugo.$(`.btn-slot-horario:text-matches("^${horario} – ")`), `horário ${horario} não foi liberado`);
    await hugo.keyboard.press('Escape');
  });
  await ctxHugo.close();

  await caso('aluno sem professor recebe aviso ao clicar em "Agendar aula"', async () => {
    const ctx = await h.novoContexto(browser); const p = await h.novaPagina(ctx);
    await h.cadastrar(p, { tipo: 'aluno', nome: 'Duda', email: `duda-${id}@t.com`, codigo });
    await p.waitForURL('**/dicionario.html', { timeout: 10000 }); await p.waitForSelector('#input-palavra-en');
    await p.waitForFunction(() => auth.currentUser, null, { timeout: 8000 });
    await p.evaluate(async () => { await db.collection('usuarios').doc(auth.currentUser.uid).update({ professorId: null }); });
    await p.reload(); await p.waitForSelector('#input-palavra-en'); await dormir(1500);
    p.ultimoDialogo = null;
    await p.click('button:has-text("Agendar aula")'); await dormir(1000);
    esperar(p.ultimoDialogo && /professor/i.test(p.ultimoDialogo), 'clique não fez nada');
    await ctx.close();
  });

  console.log('\nSemana de trabalho e idioma da aula');
  const ctxDiego = await h.novoContexto(browser); const diego = await h.novaPagina(ctxDiego);
  await h.cadastrar(diego, { tipo: 'professor', nome: 'Diego', email: `diego-${id}@t.com` });
  await diego.waitForURL('**/professor.html', { timeout: 10000 });
  await diego.waitForFunction(() => /^PROF-/.test(document.getElementById('codigo-professor').textContent), null, { timeout: 10000 });
  const codigoDiego = await diego.textContent('#codigo-professor');
  await diego.evaluate(async () => { await db.collection('usuarios').doc(professorIdAtual).update({ idiomas: ['en', 'es'], idioma: 'en' }); });
  const dispDiego = () => diego.evaluate(async () =>
    (await db.collection('usuarios').doc(professorIdAtual).collection('configuracaoAgenda').doc('dados').get()).data().disponibilidade);
  const abrirConfig = async () => {
    await diego.click('#btn-aba-agenda');
    await diego.click('button:has-text("Configurar disponibilidade")');
    await diego.waitForSelector('#modal-config-agenda:not(.modal-oculto) #config-dias-trabalho .dia-trabalho', { state: 'attached', timeout: 5000 });
  };
  const salvarConfig = async () => {
    await diego.click('#modal-config-agenda button:has-text("Salvar disponibilidade")');
    await diego.waitForSelector('#modal-config-agenda.modal-oculto', { state: 'attached', timeout: 5000 });
  };

  await caso('professor configura a semana toda de uma vez: marca os dias e cadastra os períodos', async () => {
    await abrirConfig();
    esperar(await diego.isVisible('#config-semana-igual'), 'não abriu no modo "mesmo horário em todos os dias"');
    await diego.click('.dia-trabalho[data-dia="sex"]');          // desmarca sexta
    await diego.click('#config-semana-igual button:has-text("+ Adicionar período")');
    await diego.check('#config-modalidade-online');
    await salvarConfig();
    const disp = await dispDiego();
    const esperado = JSON.stringify([{ inicio: '08:00', fim: '12:00' }, { inicio: '14:00', fim: '18:00' }, { inicio: '19:00', fim: '22:00' }]);
    for (const d of ['seg', 'ter', 'qua', 'qui']) esperar(JSON.stringify(disp[d]) === esperado, `${d}: ${JSON.stringify(disp[d])}`);
    esperar(!disp.sex && !disp.sab && !disp.dom, 'salvou dia não marcado: ' + Object.keys(disp).join(','));
  });

  await caso('períodos que se sobrepõem são recusados com explicação', async () => {
    await abrirConfig();
    await diego.fill('#config-semana-igual .linha-periodo >> nth=1 >> .periodo-inicio', '11:00');
    diego.ultimoDialogo = null;
    await diego.click('#modal-config-agenda button:has-text("Salvar disponibilidade")');
    await dormir(500);
    esperar(diego.ultimoDialogo && /sobrepõem/.test(diego.ultimoDialogo), 'aceitou períodos sobrepostos: ' + diego.ultimoDialogo);
    await diego.click('#modal-config-agenda .btn-fechar-modal');
  });

  await caso('"Ajustar dia por dia" mantém o que já estava e permite um horário diferente num dia', async () => {
    await abrirConfig();
    await diego.click('#btn-modo-dia');
    esperar(await diego.isChecked('.chk-dia-trabalha[data-dia="seg"]') && !(await diego.isChecked('.chk-dia-trabalha[data-dia="sex"]')), 'não levou os dias marcados');
    esperar((await diego.$$('.lista-periodos[data-grupo="ter"] .linha-periodo')).length === 3, 'não levou os períodos');
    await diego.click('.lista-periodos[data-grupo="ter"] .linha-periodo >> nth=2 >> .remover-periodo');
    await diego.uncheck('.chk-dia-trabalha[data-dia="qua"]');
    await salvarConfig();
    const disp = await dispDiego();
    esperar(disp.ter.length === 2 && disp.seg.length === 3 && !disp.qua, JSON.stringify(disp));
    await abrirConfig();
    esperar(await diego.isVisible('#config-dias-semana'), 'com horários diferentes, deveria reabrir no "dia por dia"');
    await diego.click('#modal-config-agenda .btn-fechar-modal');
  });

  await caso('"dia por dia": cada dia tem o seu modo (online/presencial) e o aluno só vê o modo daquele dia', async () => {
    await abrirConfig();
    esperar(await diego.isHidden('#config-modalidades-gerais'), 'mostrou a modalidade geral no modo "dia por dia"');
    await diego.check('.chk-modalidade-semana[data-dia="ter"][value="presencial"]');
    await diego.uncheck('.chk-modalidade-semana[data-dia="ter"][value="online"]');
    await salvarConfig();
    const cfg = await diego.evaluate(async () =>
      (await db.collection('usuarios').doc(professorIdAtual).collection('configuracaoAgenda').doc('dados').get()).data());
    esperar(JSON.stringify(cfg.modalidadesPorDia.ter) === '["presencial"]' && JSON.stringify(cfg.modalidadesPorDia.seg) === '["online"]',
      JSON.stringify(cfg.modalidadesPorDia));
    esperar(cfg.modalidades.includes('online') && cfg.modalidades.includes('presencial'), 'modalidade geral não somou as dos dias');
    // libera o próximo mês, caso a próxima terça já seja no mês seguinte
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + 1);
    await diego.evaluate(async (mes) => { await db.collection('usuarios').doc(professorIdAtual).collection('configuracaoAgenda').doc('dados').update({ mesesLiberados: [mes] }); },
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);

    const ctx = await h.novoContexto(browser); const p = await h.novaPagina(ctx);
    await h.cadastrar(p, { tipo: 'aluno', nome: 'Joana', email: `joana-${id}@t.com`, codigo: codigoDiego });
    await p.waitForURL('**/dicionario.html', { timeout: 10000 }); await p.waitForSelector('#input-palavra-en'); await dormir(1500);
    const proxima = (diaSemana) => { const x = new Date(); x.setDate(x.getDate() + 1); while (x.getDay() !== diaSemana) x.setDate(x.getDate() + 1);
      return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
    for (const [diaSemana, esperado, outro] of [[2, 'Presencial', 'Online'], [1, 'Online', 'Presencial']]) {
      await p.click('button:has-text("Agendar aula")');
      await p.click('.opcao-idioma-aula >> nth=0');
      const data = proxima(diaSemana);
      for (let i = 0; i < 3 && !(await p.$(`[data-calday="${data}"]`)); i++) await p.click('#btn-cal-mes-proximo');
      await p.click(`[data-calday="${data}"]`);
      await p.click('.btn-slot-horario >> nth=0');
      await p.waitForSelector('#btn-confirmar-agendamento:not([disabled])');
      esperar(!(await p.$(`input[name="modalidade-agendamento"][value="${outro.toLowerCase()}"]`)), `ofereceu ${outro} num dia só ${esperado}`);
      await p.click('#btn-confirmar-agendamento');
      await p.waitForSelector(`.agendamento-sucesso:has-text("${esperado}")`, { timeout: 8000 });
      await p.keyboard.press('Escape');
    }
    await ctx.close();
  });

  const ctxIris = await h.novoContexto(browser); const iris = await h.novaPagina(ctxIris);
  await caso('ao marcar aula, o aluno escolhe primeiro o idioma (com bandeiras)', async () => {
    const p = iris;
    await h.cadastrar(p, { tipo: 'aluno', nome: 'Iris', email: `iris-${id}@t.com`, codigo: codigoDiego });
    await p.waitForURL('**/dicionario.html', { timeout: 10000 }); await p.waitForSelector('#input-palavra-en'); await dormir(1500);
    await p.click('button:has-text("Agendar aula")');
    await p.waitForSelector('.opcao-idioma-aula', { timeout: 8000 });
    esperar((await p.$$('.opcao-idioma-aula')).length === 2, 'não mostrou os 2 idiomas do professor');
    esperar(!(await p.$('[data-calday]')), 'deixou escolher o dia antes do idioma');
    await p.click('.opcao-idioma-aula:has-text("Espanhol")');
    await p.waitForSelector('.resumo-passo:has-text("Espanhol")', { timeout: 3000 });
    // primeiro dia disponível no calendário (avança de mês se precisar)
    for (let i = 0; i < 3 && !(await p.$('[data-calday]:not(.is-retro)')); i++) await p.click('#btn-cal-mes-proximo');
    // o primeiro dia que ainda tem horário livre (à noite, os de hoje já passaram)
    const dias = (await p.$$('[data-calday]:not(.is-retro)')).length;
    for (let d = 0; d < dias; d++) {
      await p.click(`[data-calday]:not(.is-retro) >> nth=${d}`);
      if (await p.waitForSelector('.btn-slot-horario:not(.slot-passado)', { timeout: 2500 }).catch(() => null)) break;
    }
    await p.click('.btn-slot-horario:not(.slot-passado) >> nth=0');
    await p.click('#btn-confirmar-agendamento');
    await p.waitForSelector('.agendamento-sucesso:has-text("Espanhol")', { timeout: 8000 });
    const idioma = await p.evaluate(() => aulasFuturasDoAluno('es')[0] && aulasFuturasDoAluno('es')[0].idioma);
    esperar(idioma === 'es', 'aula gravada com idioma ' + idioma);
  });

  await caso('horários livres se ajustam a uma aula fora da grade (ex: 17:30)', async () => {
    const r = await iris.evaluate(() => [
      gerarSlotsLivres([{ inicio: '14:00', fim: '21:00' }], 60, 0, []).join(' '),
      gerarSlotsLivres([{ inicio: '14:00', fim: '21:00' }], 60, 0, [{ horaInicio: '17:30', horaFim: '18:30', horarioSugerido: true }]).join(' '),
      gerarSlotsLivres([{ inicio: '08:00', fim: '12:00' }], 50, 10, [{ horaInicio: '09:00', horaFim: '09:50' }]).join(' '),
      gerarSlotsLivres([{ inicio: '10:00', fim: '17:00' }], 60, 0, [{ horaInicio: '16:30', horaFim: '17:30', foraDaGrade: true }]).join(' '),
      // aula antiga só desalinhada (sem ser marcada fora da grade): a grade fica igual
      gerarSlotsLivres([{ inicio: '10:00', fim: '17:00' }], 60, 0, [{ horaInicio: '13:30', horaFim: '14:30' }]).join(' ')
    ]);
    esperar(r[0] === '14:00 15:00 16:00 17:00 18:00 19:00 20:00', 'grade normal: ' + r[0]);
    esperar(r[1] === '14:30 15:30 16:30 18:30 19:30', 'antes e depois da aula das 17:30: ' + r[1]);
    esperar(r[2] === '08:00 10:00 11:00', 'aula na grade continua igual: ' + r[2]);
    esperar(r[3] === '10:30 11:30 12:30 13:30 14:30 15:30', 'horários anteriores deslocados para a aula das 16:30: ' + r[3]);
    esperar(r[4] === '10:00 11:00 12:00 15:00 16:00', 'aula só desalinhada mexeu na grade: ' + r[4]);
  });

  await caso('aluno sugere um horário fora da agenda: vai como pedido e o professor aprova', async () => {
    const p = iris;
    const somar = (hhmm, min) => { const t = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)) + min; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
    await p.click('button:has-text("Marcar outra aula")');
    await p.click('.opcao-idioma-aula:has-text("Espanhol")');
    await p.waitForSelector('.resumo-passo:has-text("Espanhol")', { timeout: 3000 });
    // o mesmo dia da aula marcada no teste anterior
    const marcada = await p.evaluate(() => aulasFuturasDoAluno('es')[0]);
    for (let i = 0; i < 3 && !(await p.$(`[data-calday="${marcada.data}"]`)); i++) await p.click('#btn-cal-mes-proximo');
    await p.click(`[data-calday="${marcada.data}"]`);
    await p.waitForSelector('#btn-sugerir-horario', { timeout: 8000 });
    await p.click('#btn-sugerir-horario');
    // bate com a aula já marcada
    await p.fill('#input-horario-sugerido', somar(marcada.horaInicio, 15));
    await p.click('#btn-usar-horario-sugerido');
    await p.waitForSelector('#erro-horario-sugerido:has-text("bate com outra aula")', { timeout: 3000 });
    // depois do último horário da agenda (e da aula marcada)
    const fins = await p.$$eval('.btn-slot-horario', (bs) => bs.map((b) => b.textContent.split(' – ')[1]));
    const base = [...fins, marcada.horaFim].sort().pop();
    const sugerido = somar(base, 25);
    await p.fill('#input-horario-sugerido', sugerido);
    await p.click('#btn-usar-horario-sugerido');
    await p.waitForSelector(`.resumo-passo:has-text("${sugerido}") .badge-horario-sugerido`, { timeout: 3000 });
    esperar((await p.textContent('#btn-confirmar-agendamento')).includes('Pedir este horário ao professor'), 'botão sem "Pedir este horário"');
    await p.click('#btn-confirmar-agendamento');
    await p.waitForSelector('.agendamento-sucesso:has-text("Pedido de horário enviado")', { timeout: 8000 });
    const aula = await p.evaluate((h) => minhasAulasCache.find((a) => a.horaInicio === h), sugerido);
    esperar(aula && aula.status === 'pendente' && aula.horarioSugerido === true, 'aula gravada: ' + JSON.stringify(aula));
    // Na tela do aluno, a aula aparece como pedido pendente
    await p.click('button:has-text("Fechar")');
    const pendente = `#painel-minhas-aulas .cartao-aula:has-text("${sugerido}")`;
    await p.waitForSelector(`${pendente} .balao-confirmacao-pendente:has-text("professor confirmar")`, { timeout: 5000 });
    await p.waitForSelector(`${pendente} .badge-status-pendente:has-text("confirmação pendente")`, { timeout: 3000 });
    // O professor vê o pedido com "Horário sugerido" e aprova: o WhatsApp do aluno abre com a confirmação
    await diego.click('#btn-aba-agenda');
    const item = `#pedidos-reposicao .cartao-aula:has-text("Iris"):has(.badge-horario-sugerido):has-text("${sugerido}")`;
    await diego.waitForSelector(item, { timeout: 10000 });
    await diego.evaluate(() => { alunosCache.find((a) => a.nome === 'Iris').telefone = '11 97777-6666'; });
    const [abaZap] = await Promise.all([
      ctxDiego.waitForEvent('page', { timeout: 5000 }),
      diego.click(`${item} button:has-text("Aprovar")`)
    ]);
    await abaZap.waitForURL(/wa\.me/, { timeout: 5000 });
    const urlZap = decodeURIComponent(abaZap.url());
    esperar(urlZap.includes('wa.me/5511977776666') && urlZap.includes(sugerido) && urlZap.includes('Iris'), 'WhatsApp da aprovação errado: ' + urlZap);
    await abaZap.close();
    await p.waitForFunction((h) => (minhasAulasCache.find((a) => a.horaInicio === h) || {}).status === 'agendada', sugerido, { timeout: 10000 });
    await p.waitForFunction((h) => !document.querySelector('#painel-minhas-aulas .balao-confirmacao-pendente') || ![...document.querySelectorAll('#painel-minhas-aulas .cartao-aula')].some((c) => c.textContent.includes(h) && c.querySelector('.balao-confirmacao-pendente')), sugerido, { timeout: 5000 });
    await p.waitForFunction((h) => (minhasAulasCache.find((a) => a.horaInicio === h) || {}).status === 'agendada', sugerido, { timeout: 10000 });
    const avisos = await p.evaluate(async () => {
      const snap = await db.collection('usuarios').doc(auth.currentUser.uid).collection('notificacoes').where('tipo', '==', 'horario-aprovado').get();
      await Promise.all(snap.docs.map((d) => d.ref.update({ lida: true }))); // não conta nos testes seguintes
      return snap.size;
    });
    esperar(avisos === 1, 'o aluno não foi avisado da aprovação');
  });

  await caso('plano, reposições e avisos são separados por idioma', async () => {
    const blocoIris = '.aluno-bloco:has(.item-aluno:has-text("Iris"))';
    await diego.reload(); // os idiomas do professor foram trocados direto no banco, no começo
    await diego.waitForFunction(() => idiomasAtuaisProfessor.length === 2, null, { timeout: 10000 });
    await diego.click('#btn-aba-alunos');
    await diego.click(`${blocoIris} .item-aluno`);
    await diego.waitForSelector(`${blocoIris} .plano-idioma[data-idioma="es"]`, { timeout: 5000 });
    esperar((await diego.$$(`${blocoIris} .plano-idioma`)).length === 2, 'não mostrou um plano por idioma');
    await diego.click(`${blocoIris} .plano-idioma[data-idioma="es"] button[aria-label="Dar 1 hora de reposição"]`);
    await diego.waitForSelector(`${blocoIris} .plano-idioma[data-idioma="es"] .saldo-reposicoes:text-is("1h")`, { timeout: 5000 });
    esperar((await diego.textContent(`${blocoIris} .plano-idioma[data-idioma="en"] .saldo-reposicoes`)) === '0 min', 'o crédito de espanhol apareceu em inglês');

    // No aluno: o aviso do crédito de espanhol não aparece no sino do inglês
    await iris.waitForFunction(() => notificacoesCache.some((n) => n.idioma === 'es'), null, { timeout: 5000 });
    await iris.evaluate(() => trocarIdiomaAtivo('en'));
    esperar(await iris.isHidden('#contador-notificacoes'), 'aviso de espanhol contou no sino do inglês');
    esperar(/Espanhol \(1 aviso\)/.test(await iris.textContent('#seletor-idioma')), 'seletor não mostra o aviso do outro idioma');
    await iris.evaluate(() => trocarIdiomaAtivo('es'));
    esperar((await iris.textContent('#contador-notificacoes')) === '1', 'aviso não aparece no espanhol');
    // Notificação antiga (sem idioma): conta como do primeiro idioma do professor (inglês), não aparece no espanhol
    await diego.evaluate(async () => {
      const iris = alunosCache.find((a) => a.nome === 'Iris');
      await db.collection('usuarios').doc(iris.id).collection('notificacoes').add({
        tipo: 'credito-reposicao', texto: 'Você recebeu 1 crédito de reposição (aviso antigo).', lida: false,
        professorId: professorIdAtual, criadoEm: firebase.firestore.FieldValue.serverTimestamp() });
    });
    await iris.waitForFunction(() => notificacoesCache.some((n) => !n.idioma), null, { timeout: 5000 });
    esperar((await iris.textContent('#contador-notificacoes')) === '1', 'aviso antigo apareceu no espanhol');
    esperar(/Inglês \(1 aviso\)/.test(await iris.textContent('#seletor-idioma')), 'aviso antigo não foi para o inglês');
    const saldos = await iris.evaluate(async () => {
      perfilAlunoAtual = (await db.collection('usuarios').doc(auth.currentUser.uid).get()).data(); // como "Agendar aula" faz
      return ['en', 'es'].map((id) => { agendamento = { idioma: id }; return situacaoDoPlano(null).saldo; });
    });
    esperar(saldos[0] === 0 && saldos[1] === 60, 'saldos por idioma (minutos): ' + saldos);
    await iris.evaluate(() => { agendamento = null; });
  });

  await caso('Agenda filtrada por idioma; "Não foi realizada" deixa escolher o idioma da reposição', async () => {
    await iris.evaluate(async () => {
      await agendarAula(professorIdDoAluno, dataDeHojeISO(), '00:00', '00:30', 'online', auth.currentUser.uid, 'Iris', false, 'es');
    });
    await diego.click('#btn-aba-agenda');
    const cartao = '#confirmar-aulas .cartao-aula:has-text("Iris")';
    await diego.waitForSelector(cartao, { timeout: 8000 });
    await diego.click('.chip-idioma[data-idioma="en"]');
    await diego.waitForSelector(cartao, { state: 'detached', timeout: 3000 });
    await diego.click('.chip-idioma[data-idioma="es"]');
    await diego.waitForSelector(cartao, { timeout: 3000 });

    const saldoEn = () => diego.evaluate(() => creditosDoAluno(alunosCache.find((a) => a.nome === 'Iris').id, 'en').saldo);
    const antes = await saldoEn();
    await diego.click(`${cartao} button:has-text("Não foi realizada")`);
    const seletor = `${cartao} .escolha-idioma-reposicao select`;
    await diego.waitForSelector(seletor, { timeout: 3000 });
    esperar((await diego.inputValue(seletor)) === 'es', 'não veio com o idioma da aula');
    await diego.selectOption(seletor, 'en');
    await diego.click(`${cartao} button:has-text("Confirmar")`);
    await diego.waitForSelector(cartao, { state: 'detached', timeout: 5000 });
    await diego.waitForFunction((n) => creditosDoAluno(alunosCache.find((a) => a.nome === 'Iris').id, 'en').saldo > n, antes, { timeout: 5000 });
    await iris.waitForFunction(() => notificacoesCache.some((n) => n.tipo === 'aula-nao-realizada' && n.idioma === 'en'), null, { timeout: 5000 });
  });

  await caso('seletor de idioma no topo vale para o painel; cada idioma pode ter a própria configuração de aulas', async () => {
    await diego.click('#seletor-idioma-professor .chip-idioma[data-idioma="es"]');
    await diego.waitForSelector('#visao-geral-turma .metrica-label:has-text("de Espanhol")', { timeout: 3000 });

    // Configurar disponibilidade abre no idioma do topo; Espanhol ganha aulas de 1h30
    await diego.click('#btn-aba-agenda');
    await diego.click('button:has-text("Configurar disponibilidade")');
    await diego.waitForSelector('#modal-config-agenda:not(.modal-oculto)', { timeout: 5000 });
    esperar((await diego.inputValue('#config-idioma-alvo')) === 'es', 'não abriu no idioma escolhido no topo');
    esperar(await diego.isHidden('#config-campos-aula'), 'idioma sem configuração própria mostrou os campos');
    await diego.check('#config-idioma-proprio');
    await diego.selectOption('#config-duracao-aula', '90');
    await diego.click('#modal-config-agenda button:has-text("Salvar disponibilidade")');
    await diego.waitForSelector('#modal-config-agenda.modal-oculto', { state: 'attached', timeout: 5000 });
    const cfg = await diego.evaluate(() => configAgendaAtual);
    esperar(cfg.porIdioma && cfg.porIdioma.es && cfg.porIdioma.es.duracaoAulaMinutos === 90, 'não gravou a configuração do espanhol');
    esperar(cfg.duracaoAulaMinutos !== 90, 'mudou a configuração padrão junto');

    // O aluno, ao escolher Espanhol, vê horários de 1h30; em Inglês, a duração padrão
    const duracaoDoPrimeiroHorario = async (nomeIdioma) => {
      await iris.evaluate(() => fecharAgendamento()); // a janela de um agendamento anterior pode ter ficado aberta
      await iris.click('button:has-text("Agendar aula")');
      await iris.waitForSelector('.opcao-idioma-aula', { timeout: 8000 });
      await iris.click(`.opcao-idioma-aula:has-text("${nomeIdioma}")`);
      for (let i = 0; i < 3 && !(await iris.$('[data-calday]:not(.is-retro)')); i++) await iris.click('#btn-cal-mes-proximo');
      await iris.click('[data-calday]:not(.is-retro) >> nth=0');
      await iris.waitForSelector('.btn-slot-horario', { timeout: 8000 });
      const texto = await iris.textContent('.btn-slot-horario >> nth=0');
      await iris.evaluate(() => fecharAgendamento());
      const [ini, fim] = texto.split(' – ').map((h) => minutosDoHorarioTeste(h));
      return fim - ini;
    };
    const minutosDoHorarioTeste = (h) => { const [a, b] = h.trim().split(':').map(Number); return a * 60 + b; };
    esperar((await duracaoDoPrimeiroHorario('Espanhol')) === 90, 'espanhol não usou 1h30');
    esperar((await duracaoDoPrimeiroHorario('Inglês')) === cfg.duracaoAulaMinutos, 'inglês não usou a duração padrão');
    await diego.click('#seletor-idioma-professor .chip-idioma >> nth=0'); // volta para "Todos"
  });
  await ctxIris.close();
  await ctxDiego.close();

  console.log('\nWhatsApp do professor e tema noturno');
  await caso('professor cadastra o WhatsApp em Configurações; aparece também em "Configurar disponibilidade"', async () => {
    await prof.click('#btn-aba-config');
    esperar(await prof.isVisible('#aviso-sem-whatsapp'), 'sem aviso de WhatsApp não cadastrado');
    await prof.fill('#input-whatsapp-professor', '123');
    await prof.click('.secao-whatsapp-professor button:has-text("Salvar WhatsApp")');
    await prof.waitForSelector('#status-whatsapp-professor:has-text("inválido")', { timeout: 3000 });
    await prof.fill('#input-whatsapp-professor', '11 97777-6666');
    await prof.click('.secao-whatsapp-professor button:has-text("Salvar WhatsApp")');
    await prof.waitForSelector('#status-whatsapp-professor:has-text("Salvo")', { timeout: 5000 });
    esperar(await prof.isHidden('#aviso-sem-whatsapp'), 'aviso continuou depois de salvar');
    const cfg = await prof.evaluate(async () => (await db.collection('usuarios').doc(professorIdAtual).collection('configuracaoAgenda').doc('dados').get()).data());
    esperar(cfg.whatsapp === '11 97777-6666' && cfg.disponibilidade && Object.keys(cfg.disponibilidade).length, 'não gravou o WhatsApp (ou apagou a disponibilidade)');
    await prof.click('#btn-aba-agenda');
    await prof.click('button:has-text("Configurar disponibilidade")');
    await prof.waitForSelector('#modal-config-agenda:not(.modal-oculto)', { timeout: 5000 });
    esperar(await prof.isVisible('#config-whatsapp') && (await prof.inputValue('#config-whatsapp')) === '11 97777-6666', 'WhatsApp não aparece na configuração da agenda');
  });

  await caso('professor configura a mensagem de cancelamento; aluno cancela e o WhatsApp abre com ela', async () => {
    await prof.click('#modal-config-agenda .btn-fechar-modal').catch(() => {});
    await prof.click('#btn-aba-config');
    await prof.click('.secao-mensagens-whatsapp summary');
    await prof.fill('#mensagem-cancelamento', 'Oi prof, não vou poder ir na aula de {data} às {horario}.\nTipo: {tipo}\n— {aluno}');
    await prof.waitForFunction(() => /— Ana$/.test(document.getElementById('previa-cancelamento').textContent), null, { timeout: 3000 });
    esperar(!/Tipo:/.test(await prof.textContent('#previa-cancelamento')), 'linha com campo vazio não sumiu na prévia');
    await prof.click('.secao-mensagens-whatsapp button:has-text("Salvar mensagens")');
    await prof.waitForSelector('#status-mensagens-whatsapp:has-text("salvas")', { timeout: 5000 });
    const cfg = await prof.evaluate(async () => (await db.collection('usuarios').doc(professorIdAtual).collection('configuracaoAgenda').doc('dados').get()).data());
    esperar(cfg.mensagensWhatsapp && /não vou poder ir/.test(cfg.mensagensWhatsapp.cancelamento) && !cfg.mensagensWhatsapp.confirmacao, 'mensagens gravadas erradas');
    esperar(cfg.whatsapp && cfg.disponibilidade, 'salvar as mensagens apagou o resto da configuração');

    // A Bia tem uma aula marcada e cancela: o WhatsApp do professor (cadastrado agora há
    // pouco, sem a Bia recarregar a página) abre com a mensagem configurada
    const dia = dataDaqui(9);
    await aluno.evaluate(async (d) => { await agendarAula(professorIdDoAluno, d, '06:10', '07:00', 'online', auth.currentUser.uid, 'Bia', false, 'en', 'agendada'); }, dia);
    await aluno.click('.letra-tab[title="Início"]'); // as aulas ficam no painel da tela Início
    await aluno.waitForSelector('#lista-minhas-aulas .cartao-aula:has-text("06:10")', { timeout: 5000 });
    await aluno.click('#lista-minhas-aulas .cartao-aula:has-text("06:10") button:has-text("Cancelar")');
    await aluno.waitForSelector('#modal-confirmar-whatsapp:not(.modal-oculto) #btn-confirmar-whatsapp:has-text("WhatsApp")', { timeout: 3000 });
    const [aba] = await Promise.all([ctxA.waitForEvent('page', { timeout: 5000 }), aluno.click('#btn-confirmar-whatsapp')]);
    await aba.waitForURL(/wa\.me/, { timeout: 5000 });
    const url = decodeURIComponent(aba.url());
    esperar(url.includes('wa.me/5511977776666') && url.includes('não vou poder ir na aula de ' + dia.split('-').reverse().join('/') + ' às 06:10') && url.includes('— Bia'), 'mensagem errada: ' + url);
    esperar(!url.includes('Tipo:'), 'linha "Tipo:" de uma aula normal não sumiu');
    await aba.close();
    await aluno.waitForSelector('#modal-confirmar-whatsapp a.btn-abrir-whatsapp', { timeout: 3000 });
    await aluno.click('#btn-fechar-confirmar-whatsapp');
    await aluno.waitForFunction((d) => minhasAulasCache.some((a) => a.data === d && a.horaInicio === '06:10' && a.status === 'cancelada'), dia, { timeout: 5000 });
  });

  await caso('notificação: o ✓ (visto) tira a notificação da lista (aluno e professor)', async () => {
    for (const [p, cache] of [[aluno, 'notificacoesCache'], [prof, 'notificacoesProfessorCache']]) {
      const antes = await p.evaluate((c) => eval(c).length, cache);
      esperar(antes > 0, 'sem notificação para testar');
      await p.click('#btn-notificacoes');
      const primeira = await p.evaluate((c) => eval(c)[0].id, cache);
      await p.click('#lista-notificacoes .item-notificacao >> nth=0 >> .btn-visto');
      await p.waitForFunction(({ c, n }) => eval(c).length === n - 1, { c: cache, n: antes }, { timeout: 5000 });
      // Foi apagada de verdade, não só escondida
      await p.waitForFunction(async (id) => !(await db.collection('usuarios').doc(auth.currentUser.uid).collection('notificacoes').doc(id).get()).exists, primeira, { timeout: 5000 });
      await p.keyboard.press('Escape');
    }
  });

  await caso('as caixas de aviso são do app (não as do navegador)', async () => {
    let nativa = null;
    const ouvir = (d) => { nativa = d.message(); };
    prof.on('dialog', ouvir);
    await prof.evaluate(() => { window.__caixasSalvas = window.__caixasDeTeste; window.__caixasDeTeste = null;
      window.__respostaTeste = confirmar('Excluir isso?', { botao: 'Excluir', perigo: true }); });
    await prof.waitForSelector('#modal-caixa:not(.modal-oculto) .texto-caixa:has-text("Excluir isso?")', { timeout: 3000 });
    esperar(await prof.$('#modal-caixa .btn-perigo:has-text("Excluir")'), 'sem o botão vermelho "Excluir"');
    await prof.click('#modal-caixa button:has-text("Voltar")');
    esperar((await prof.evaluate(() => window.__respostaTeste)) === false, '"Voltar" não respondeu "não"');
    await prof.evaluate(() => { window.__respostaTeste = perguntar('Novo nome:', 'Ana'); });
    await prof.fill('#campo-caixa', 'Ana Paula');
    await prof.keyboard.press('Enter');
    esperar((await prof.evaluate(() => window.__respostaTeste)) === 'Ana Paula', 'Enter não salvou o texto digitado');
    await prof.evaluate(() => alert('Aviso do app'));
    await prof.waitForSelector('#modal-caixa:not(.modal-oculto) .texto-caixa:has-text("Aviso do app")', { timeout: 3000 });
    await prof.keyboard.press('Escape');
    await prof.waitForSelector('#modal-caixa.modal-oculto', { state: 'attached', timeout: 3000 });
    await prof.evaluate(() => { window.__caixasDeTeste = window.__caixasSalvas; });
    prof.off('dialog', ouvir);
    esperar(nativa === null, 'apareceu uma caixa do navegador: ' + nativa);
  });

  await caso('tema noturno: os campos da configuração têm fundo escuro (texto legível)', async () => {
    await prof.click('#btn-aba-agenda');
    await prof.click('button:has-text("Configurar disponibilidade")');
    await prof.waitForSelector('#modal-config-agenda:not(.modal-oculto)', { timeout: 5000 });
    await prof.evaluate(() => aplicarTema('noturno'));
    const claros = await prof.evaluate(() => ['config-duracao-aula', 'config-intervalo-aula', 'config-whatsapp'].filter((id) => {
      const [r, g, b] = getComputedStyle(document.getElementById(id)).backgroundColor.match(/\d+/g).map(Number);
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.5;
    }));
    await prof.evaluate(() => aplicarTema('classico'));
    await prof.click('#modal-config-agenda .btn-fechar-modal');
    esperar(claros.length === 0, 'campos com fundo claro no tema noturno: ' + claros.join(', '));
  });

  console.log('\nLista de alunos');
  await caso('alunos em ordem alfabética; abrir um aluno fecha o que estava aberto', async () => {
    await prof.click('#btn-aba-alunos');
    const emOrdem = (lista) => JSON.stringify(lista) === JSON.stringify([...lista].sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' })));
    const nomes = await prof.$$eval('#lista-alunos .item-aluno .nome-aluno', (els) => els.map((e) => e.textContent.trim()));
    esperar(nomes.length >= 3, 'poucos alunos para testar: ' + nomes.join(', '));
    esperar(emOrdem(nomes), 'fora de ordem: ' + nomes.join(', '));
    const semApp = await prof.$$eval('#lista-alunos-sem-app .cartao-aluno-sem-app .aula-info > strong', (els) => els.map((e) => e.textContent.trim()));
    esperar(emOrdem(semApp), 'alunos sem app fora de ordem: ' + semApp.join(', '));
    // Fecha o que estiver aberto, abre o primeiro e depois o segundo
    for (const aberto of await prof.$$('#lista-alunos .item-aluno.aberto')) await aberto.click();
    await prof.click('#lista-alunos .aluno-bloco >> nth=0 >> .item-aluno');
    await prof.click('#lista-alunos .aluno-bloco >> nth=1 >> .item-aluno');
    const abertos = await prof.$$eval('#lista-alunos .item-aluno.aberto .nome-aluno', (els) => els.map((e) => e.textContent.trim()));
    esperar(abertos.length === 1 && abertos[0] === nomes[1], 'abertos: ' + abertos.join(', '));
  });

  await caso('Sala de aula do aluno também tem Nova palavra, Palavras recentes e Minhas anotações', async () => {
    await aluno.click('.letra-tab[title="Início"]').catch(() => {});
    await aluno.click('#btn-sala-aula');
    await aluno.waitForSelector('#tela-sala-aula:not([hidden])', { timeout: 5000 });
    for (const sel of ['#input-palavra-en', '#lista-palavras-recentes', '#input-anotacoes']) {
      esperar(await aluno.isVisible(sel), `${sel} não aparece na Sala de aula`);
    }
    esperar(!(await aluno.isVisible('#numeros-progresso')), 'o progresso apareceu na Sala de aula');
    await aluno.fill('#input-palavra-en', 'whiteboard'); await aluno.fill('#input-palavra-pt', 'lousa');
    await aluno.click('#btn-adicionar-palavra');
    await aluno.waitForSelector('#lista-palavras-recentes .chip-palavra:has-text("whiteboard")', { timeout: 8000 });
    esperar(await aluno.isVisible('#tela-sala-aula'), 'adicionar a palavra tirou o aluno da Sala de aula');
    await aluno.click('.btn-voltar-sala');
  });

  console.log('\nAula esquecida');
  await caso('aluno registra uma aula que já aconteceu (esqueceu de marcar); o professor confirma', async () => {
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const ctxPr = await h.novoContexto(browser); const pr = await h.novaPagina(ctxPr);
    await h.cadastrar(pr, { tipo: 'professor', nome: 'Rafa', email: `rafa-${id}@t.com` });
    await pr.waitForURL('**/professor.html', { timeout: 10000 });
    await pr.waitForFunction(() => /^PROF-/.test(document.getElementById('codigo-professor').textContent), null, { timeout: 10000 });
    const codigoRafa = await pr.textContent('#codigo-professor');
    await pr.evaluate(async () => {
      const manha = [{ inicio: '07:00', fim: '12:00' }];
      await db.collection('usuarios').doc(professorIdAtual).collection('configuracaoAgenda').doc('dados').set({
        duracaoAulaMinutos: 60, intervaloMinutos: 0, modalidades: ['online'], whatsapp: '', mesesLiberados: [],
        disponibilidade: { dom: manha, seg: manha, ter: manha, qua: manha, qui: manha, sex: manha, sab: manha } });
    });
    const ctxAl = await h.novoContexto(browser); const al = await h.novaPagina(ctxAl);
    await h.cadastrar(al, { tipo: 'aluno', nome: 'Léo', email: `leo-${id}@t.com`, codigo: codigoRafa });
    await al.waitForURL('**/dicionario.html', { timeout: 10000 }); await al.waitForSelector('#input-palavra-en');
    await al.waitForFunction(() => professorIdDoAluno, null, { timeout: 8000 });
    const doisDiasAtras = new Date(); doisDiasAtras.setDate(doisDiasAtras.getDate() - 2);
    const dia = iso(doisDiasAtras);
    await al.click('#lista-minhas-aulas .btn-marcar-aula');
    await al.waitForSelector('#calendario-agendamento .cal-grid', { timeout: 8000 });
    if (!(await al.$(`[data-calday="${dia}"]`))) await al.click('#btn-cal-mes-anterior');
    esperar(await al.$(`[data-calday="${dia}"].is-retro`), 'dia de 2 dias atrás não pode ser escolhido');
    const oitoDiasAtras = new Date(); oitoDiasAtras.setDate(oitoDiasAtras.getDate() - 8);
    esperar(!(await al.$(`[data-calday="${iso(oitoDiasAtras)}"]`)), 'dia de 8 dias atrás pode ser escolhido');
    await al.click(`[data-calday="${dia}"]`);
    await al.waitForSelector('.btn-slot-horario.slot-passado:text-matches("^08:00 – ")', { timeout: 8000 });
    await al.waitForSelector('.dica-registro', { timeout: 3000 });
    await al.click('.btn-slot-horario:text-matches("^08:00 – ")');
    await al.click('#btn-confirmar-agendamento');
    await al.waitForSelector('.agendamento-sucesso h3:has-text("Aula registrada")', { timeout: 8000 });
    // O professor é avisado e confirma em "aulas para confirmar"
    await pr.waitForFunction(() => notificacoesProfessorCache.some((n) => /registrou uma aula que já aconteceu/.test(n.texto)), null, { timeout: 8000 });
    await pr.click('#btn-aba-agenda');
    await pr.waitForSelector('#confirmar-aulas .cartao-aula:has-text("Léo")', { timeout: 5000 });
    await pr.click('#confirmar-aulas .cartao-aula:has-text("Léo") button:has-text("Foi realizada")');
    await pr.waitForFunction((d) => aulasCache.some((a) => a.data === d && a.horaInicio === '08:00' && a.status === 'concluida'), dia, { timeout: 5000 });
    // A aula confirmada aparece em "Aulas feitas no mês" no Início do aluno (se for deste mês)
    if (dia.slice(0, 7) === iso(new Date()).slice(0, 7)) {
      await al.keyboard.press('Escape');
      await al.waitForSelector(`#lista-aulas-mes li:has-text("08:00 – 09:00")`, { timeout: 8000 });
      esperar(/1\s*aula/.test(await al.textContent('#lista-aulas-mes .resumo-aulas-mes')), 'resumo das aulas do mês errado');
    }
    await ctxAl.close(); await ctxPr.close();
  });

  console.log('\nCelular (375 px)');
  for (const [nome, pg] of [['aluno', aluno], ['professor', prof]]) {
    await caso(`tela do ${nome} cabe na largura do celular, sem rolagem lateral`, async () => {
      await pg.setViewportSize({ width: 375, height: 800 });
      await pg.reload(); await dormir(2500);
      const { sw, cw } = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      esperar(sw <= cw + 1, `largura ${sw}px > ${cw}px`);
    });
  }

  console.log('\nConversa, checklist, vários arquivos e horário diferente');
  await prof.goto(`${SITE}/professor.html`);
  await prof.waitForFunction(() => typeof alunosCache !== 'undefined' && alunosCache.some((a) => a.nome === 'Bia'), null, { timeout: 15000 });
  await aluno.goto(`${SITE}/dicionario.html`);
  await aluno.waitForSelector('#input-palavra-en', { timeout: 10000 });

  await caso('aluno manda mensagem; o professor vê o contador, abre a conversa e responde', async () => {
    await aluno.waitForSelector('#btn-conversa:not([hidden])', { timeout: 8000 });
    await aluno.click('#btn-conversa');
    await aluno.fill('#input-conversa', 'Professor, posso trocar a aula de quinta?');
    await aluno.click('#btn-enviar-conversa');
    await aluno.waitForSelector('.bolha-conversa.minha:has-text("posso trocar a aula")', { timeout: 5000 });
    await aluno.click('#modal-conversa .btn-fechar-modal');
    await prof.waitForSelector('#contador-conversa:not([hidden]):text-is("1")', { timeout: 8000 });
    await prof.click('#btn-conversa');
    await prof.waitForSelector('.item-conversa.tem-novas:has-text("Bia"):has-text("posso trocar a aula")', { timeout: 5000 });
    await prof.click('.item-conversa:has-text("Bia")');
    await prof.waitForSelector('.bolha-conversa.dele:has-text("posso trocar a aula")', { timeout: 5000 });
    await prof.waitForSelector('#contador-conversa[hidden]', { state: 'attached', timeout: 5000 });
    await prof.fill('#input-conversa', 'Pode sim! Marque sexta às 10h.');
    await prof.press('#input-conversa', 'Enter');
    await prof.waitForSelector('.bolha-conversa.minha:has-text("Marque sexta")', { timeout: 5000 });
    await prof.click('#modal-conversa .btn-fechar-modal');
    await aluno.waitForSelector('#contador-conversa:not([hidden]):text-is("1")', { timeout: 8000 });
    await aluno.click('#btn-conversa');
    await aluno.waitForSelector('.bolha-conversa.dele:has-text("Marque sexta")', { timeout: 5000 });
    await aluno.waitForSelector('#contador-conversa[hidden]', { state: 'attached', timeout: 5000 });
    await aluno.click('#modal-conversa .btn-fechar-modal');
  });

  await caso('checklist: o professor cria os tópicos, escolhe os alunos e marca o que cada um já viu', async () => {
    await prof.click('#btn-aba-config');
    await prof.fill('#input-topico-checklist', 'Verbo to be');
    await prof.click('#secao-checklist button:has-text("Adicionar tópico")');
    await prof.waitForSelector('.item-topico-checklist:has-text("Verbo to be"):has-text("Todos os alunos")', { timeout: 5000 });
    // Um tópico só para a Gabi
    await prof.fill('#input-topico-checklist', 'Phrasal verbs');
    await prof.click('#quem-usa-novo-topico label:has-text("Só alguns alunos")');
    await prof.click('#quem-usa-novo-topico .alunos-quem-ve label:has-text("Gabi")');
    await prof.click('#secao-checklist button:has-text("Adicionar tópico")');
    await prof.waitForSelector('.item-topico-checklist:has-text("Phrasal verbs"):has-text("Gabi")', { timeout: 5000 });
    // A Bia vê só o tópico que vale para ela
    await aluno.waitForSelector('#painel-checklist:not(.oculto) .item-checklist:has-text("Verbo to be")', { timeout: 8000 });
    esperar(!(await aluno.$('#painel-checklist .item-checklist:has-text("Phrasal verbs")')), 'a Bia viu o tópico da Gabi');
    esperar((await aluno.textContent('#painel-checklist .progresso-checklist')).includes('0 de 1'), 'progresso errado');
    // O professor marca na aba Checklist da Bia
    await prof.click('#btn-aba-alunos');
    const blocoBia = '.aluno-bloco:has(.item-aluno:has-text("Bia"))';
    if (!(await prof.$(`${blocoBia} .abas-detalhe`))) await prof.click(`${blocoBia} .item-aluno`);
    await prof.click(`${blocoBia} .aba-detalhe:has-text("Checklist")`);
    await prof.waitForSelector(`${blocoBia} .checklist-aluno .item-checklist:has-text("Verbo to be")`, { timeout: 5000 });
    esperar(!(await prof.$(`${blocoBia} .checklist-aluno .item-checklist:has-text("Phrasal verbs")`)), 'tópico da Gabi apareceu na Bia');
    await prof.click(`${blocoBia} .checklist-aluno .item-checklist:has-text("Verbo to be") input`);
    await aluno.waitForSelector('#painel-checklist .item-checklist.feito:has-text("Verbo to be")', { timeout: 8000 });
    esperar((await aluno.textContent('#painel-checklist .progresso-checklist')).includes('1 de 1'), 'progresso não subiu');
    esperar(!(await aluno.$('#painel-checklist input')), 'o aluno consegue marcar');
  });

  await caso('professor envia vários arquivos de uma vez (cada um com o nome do arquivo como título)', async () => {
    await prof.click('#btn-aba-sala');
    await prof.evaluate(() => mostrarJanelaSala('documentos'));
    await prof.waitForSelector('#form-biblioteca', { state: 'visible', timeout: 5000 });
    await prof.setInputFiles('#arquivo-biblioteca', [
      { name: 'Unit 4 - Reading.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.1\n%%EOF') },
      { name: 'Unit 4 - Listening.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(1024, 3) },
      { name: 'Unit 4 - Notas.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.alloc(100) }
    ]);
    esperar((await prof.$$('#nome-arquivo-biblioteca .arquivo-da-lista')).length === 2, 'não listou os 2 arquivos aceitos');
    esperar(/Notas\.docx/.test(await prof.textContent('#status-biblioteca')), 'não avisou do Word recusado');
    esperar(await prof.isHidden('#titulo-biblioteca'), 'campo de título continuou com vários arquivos');
    esperar((await prof.textContent('#btn-enviar-biblioteca')).includes('Enviar 2 arquivos'), 'botão sem a quantidade');
    await prof.click('#btn-enviar-biblioteca');
    await prof.waitForSelector('#status-biblioteca:has-text("2 documentos enviados")', { timeout: 15000 });
    const titulos = await prof.evaluate(() => bibliotecaCache.map((d) => d.titulo));
    esperar(titulos.includes('Unit 4 - Reading') && titulos.includes('Unit 4 - Listening'), 'documentos: ' + titulos.join(', '));
    esperar(await prof.isHidden('#nome-arquivo-biblioteca'), 'a lista de arquivos não limpou');
    esperar(await prof.isVisible('#titulo-biblioteca'), 'o campo de título não voltou');
    await aluno.waitForFunction(() => notificacoesCache.some((n) => /2 novos documentos de aula/.test(n.texto)), null, { timeout: 8000 });
  });

  await caso('professor renomeia um documento', async () => {
    prof.respostaPrompt = 'Unit 4 - Leitura';
    await prof.click('.item-biblioteca:has-text("Unit 4 - Reading") button:has-text("Renomear")');
    await prof.waitForSelector('.item-biblioteca:has-text("Unit 4 - Leitura")', { timeout: 5000 });
    prof.respostaPrompt = undefined;
  });

  await caso('tela dividida: duas abas do professor lado a lado; clicar na aba do lado troca; fechar volta a uma', async () => {
    await prof.setViewportSize({ width: 1100, height: 900 }); // os testes de celular deixaram a tela estreita
    await prof.click('#btn-aba-agenda');
    await prof.click('#btn-dividir-tela');
    await prof.waitForSelector('#lado-dividido #painel-aba-alunos', { timeout: 3000 });
    esperar(await prof.isVisible('#painel-aba-agenda') && await prof.isVisible('#painel-aba-alunos'), 'as duas abas não estão visíveis');
    await prof.selectOption('#select-lado-dividido', 'config');
    await prof.waitForSelector('#lado-dividido #painel-aba-config', { timeout: 3000 });
    esperar(await prof.isHidden('#painel-aba-alunos'), 'a aba que saiu do lado continuou aparecendo');
    await prof.click('#btn-aba-config'); // estava no lado: troca com a principal
    esperar(await prof.evaluate(() => abaAtivaDoProfessor()) === 'config' && await prof.evaluate(() => telaDividida.ladoProfessor) === 'agenda', 'não trocou os lados');
    await prof.click('#lado-dividido .btn-fechar-divisao');
    esperar(await prof.isHidden('#painel-aba-agenda') && await prof.isVisible('#painel-aba-config'), 'não voltou para uma tela só');
    esperar(!(await prof.$('#lado-dividido #painel-aba-agenda')), 'o painel não voltou para o lugar');
    // Em tela estreita (celular) o botão não aparece
    await prof.setViewportSize({ width: 800, height: 900 });
    await prof.waitForSelector('#btn-dividir-tela', { state: 'hidden', timeout: 3000 }).catch(() => { throw new Error('botão aparece em tela estreita'); });
    await prof.setViewportSize({ width: 1100, height: 900 });
  });

  await caso('tela dividida do aluno: Sala de aula de um lado e o painel do outro', async () => {
    await aluno.setViewportSize({ width: 1100, height: 900 });
    await aluno.evaluate(() => abrirSalaDeAula());
    await aluno.click('#btn-dividir-tela-sala');
    await aluno.waitForSelector('#lado-dividido #tela-sala-aula #corpo-sala-aula', { timeout: 3000 });
    esperar(await aluno.isVisible('#input-palavra-en'), 'o painel não aparece ao lado da Sala de aula');
    await aluno.click('#lado-dividido .btn-fechar-divisao');
    esperar(await aluno.isHidden('#tela-sala-aula'), 'a Sala de aula continuou aberta');
  });

  await caso('"Marcar aula" do professor: "Não achou o horário? Marque um horário diferente"', async () => {
    await prof.click('#btn-aba-agenda');
    await prof.evaluate(() => abrirMarcarAula());
    await prof.waitForSelector('#btn-outro-horario:has-text("Marque um horário diferente")', { timeout: 3000 });
    await prof.click('#btn-outro-horario');
    esperar(await prof.isVisible('#marcar-hora') && await prof.isVisible('#dica-horario-manual'), 'não mostrou o campo de horário');
    await prof.click('#btn-outro-horario');
    esperar(await prof.isHidden('#marcar-hora'), 'não voltou para a grade');
    await prof.evaluate(() => fecharMarcarAula());
  });

  console.log('\nAgenda do professor: compromissos e lembretes');
  {
    const ctxL = await h.novoContexto(browser);
    await ctxL.grantPermissions(['notifications'], { origin: SITE });
    await ctxL.addInitScript(() => { window.__tokenNotificacaoTeste = async () => 'tok-e2e-123'; });
    // O servidor dos lembretes ainda não configurado (como antes de pôr as chaves na Vercel)
    await ctxL.route('**/api/lembretes', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"erro":"servidor-nao-configurado"}' }));
    const pl = await h.novaPagina(ctxL);
    await h.cadastrar(pl, { tipo: 'professor', nome: 'Lia Lembretes', email: `lia-${id}@t.com` });
    await pl.waitForURL('**/professor.html', { timeout: 10000 });
    await pl.waitForFunction(() => typeof professorIdAtual !== 'undefined' && professorIdAtual, null, { timeout: 10000 });
    await pl.click('#btn-aba-agenda');
    const hoje = await pl.evaluate(() => dataDeHojeISO());

    await caso('professor anota um compromisso no dia (aparece no dia, no calendário e no topo da agenda)', async () => {
      await pl.click(`[data-calday="${hoje}"]`);
      await pl.waitForSelector('#compromisso-texto');
      await pl.fill('#compromisso-texto', 'Médico');
      await pl.fill('#compromisso-fim', '15:00');
      await pl.click('#btn-adicionar-compromisso');
      esperar(/horário de início/.test(await pl.textContent('#status-compromisso')), 'aceitou fim sem início');
      await pl.fill('#compromisso-fim', '');
      await pl.click('#btn-adicionar-compromisso');
      await pl.waitForSelector('#lista-compromissos-dia .item-compromisso:has-text("Médico"):has-text("Dia todo")', { timeout: 5000 });
      await pl.waitForSelector(`[data-calday="${hoje}"] .cal-compromisso`, { timeout: 3000 });
      await pl.waitForSelector('#compromissos-proximos:has-text("Médico")', { timeout: 3000 });
      esperar((await pl.inputValue('#compromisso-texto')) === '', 'o campo não limpou');
    });

    await caso('professor apaga o compromisso', async () => {
      await pl.click('#lista-compromissos-dia .btn-remover-compromisso');
      await pl.waitForFunction(() => !document.querySelector('#lista-compromissos-dia .item-compromisso'), null, { timeout: 5000 });
      esperar(!(await pl.$(`[data-calday="${hoje}"] .cal-compromisso`)), 'o marcador continuou no calendário');
      esperar(!(await pl.$('#compromissos-proximos')), 'continuou no topo da agenda');
    });

    await caso('professor liga os lembretes neste aparelho (1 hora antes, por padrão)', async () => {
      await pl.click('#btn-lembretes-aulas');
      await pl.click('#btn-ligar-lembretes');
      await pl.waitForSelector('#modal-lembretes .estado-lembretes.ligado', { timeout: 8000 });
      const aparelhos = await pl.evaluate(async () => (await db.collection('usuarios').doc(professorIdAtual).collection('dispositivos').get()).docs.map((d) => d.data()));
      esperar(aparelhos.length === 1 && aparelhos[0].token === 'tok-e2e-123' && aparelhos[0].antecedencia === 60 && aparelhos[0].fuso, 'aparelho não foi gravado: ' + JSON.stringify(aparelhos));
      esperar((await pl.textContent('#btn-lembretes-aulas')).includes('Lembretes ligados'), 'o botão da agenda não mudou');
    });

    await caso('professor troca para 30 minutos antes', async () => {
      await pl.selectOption('#select-antecedencia', '30');
      await pl.waitForFunction(async () => (await db.collection('usuarios').doc(professorIdAtual).collection('dispositivos').get()).docs[0].data().antecedencia === 30, null, { timeout: 5000, polling: 300 });
    });

    await caso('"Mandar um teste" com o servidor ainda sem configurar explica e avisa pelo próprio app', async () => {
      await pl.evaluate(() => { window.__notificacoes = []; window.mostrarNotificacaoLocal = (n) => { window.__notificacoes.push(n); }; });
      await pl.click('#modal-lembretes button:has-text("Mandar um teste")');
      await pl.waitForFunction(() => /servidor ainda não está configurado/.test(document.getElementById('status-lembretes').textContent), null, { timeout: 5000 });
      esperar((await pl.evaluate(() => window.__notificacoes.length)) === 1, 'não mostrou o aviso de teste');
    });

    await caso('com o painel aberto, o próprio app avisa antes do compromisso (uma vez só)', async () => {
      const titulo = await pl.evaluate(() => {
        // O Chromium sem tela informa "denied" mesmo com a permissão dada ao contexto
        Object.defineProperty(Notification, 'permission', { get: () => 'granted', configurable: true });
        window.__notificacoes = [];
        const inicio = new Date(Date.now() + 20 * 60000);
        const hora = `${String(inicio.getHours()).padStart(2, '0')}:${String(inicio.getMinutes()).padStart(2, '0')}`;
        anotacoesAgendaCache.teste = { tipo: 'compromisso', data: chaveDataISO(inicio), horaInicio: hora, texto: 'Reunião' };
        anotacoesAgendaCache.longe = { tipo: 'compromisso', data: chaveDataISO(inicio), horaInicio: '', texto: 'Sem hora' };
        verificarLembretesLocais();
        verificarLembretesLocais();
        delete anotacoesAgendaCache.teste; delete anotacoesAgendaCache.longe;
        return `Compromisso às ${hora}`;
      });
      const avisos = await pl.evaluate(() => window.__notificacoes);
      esperar(avisos.length === 1 && avisos[0].titulo === titulo && /Reunião/.test(avisos[0].corpo), 'avisos: ' + JSON.stringify(avisos));
    });

    await caso('professor desliga os lembretes neste aparelho', async () => {
      await pl.click('#modal-lembretes button:has-text("Desligar neste aparelho")');
      await pl.waitForSelector('#btn-ligar-lembretes', { timeout: 5000 });
      const total = await pl.evaluate(async () => (await db.collection('usuarios').doc(professorIdAtual).collection('dispositivos').get()).size);
      esperar(total === 0, 'o aparelho continuou gravado');
      esperar((await pl.textContent('#btn-lembretes-aulas')).includes('Lembretes antes das aulas'), 'o botão não voltou');
      esperar(await pl.evaluate(() => getComputedStyle(document.getElementById('modal-lembretes')).position) === 'fixed', 'a janela dos lembretes não abre por cima da página');
      await pl.click('#modal-lembretes .btn-fechar-modal');
    });

    // Lia não tem aula nenhuma: todo dia de atendimento passado é "dia sem aula"
    const diasSemAulaEsperados = () => pl.evaluate(async () => {
      const todos = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
      configAgendaAtual = { ...configAgendaAtual, disponibilidade: Object.fromEntries(todos.map((d) => [d, [{ inicio: '08:00', fim: '12:00' }]])) };
      const hojeIso = dataDeHojeISO();
      const ate = new Date().getHours() >= HORA_AVISO_SEM_AULA ? hojeIso : somarDiasISO(hojeIso, -1);
      configAgendaAtual.avisoSemAulaVerificadoAte = somarDiasISO(hojeIso, -3);
      const dias = [];
      for (let d = somarDiasISO(hojeIso, -2); d <= ate; d = somarDiasISO(d, 1)) dias.push(d);
      return { dias, ate };
    });
    const avisosSemAula = () => pl.evaluate(async () => (await db.collection('usuarios').doc(professorIdAtual).collection('notificacoes').get()).docs
      .map((d) => d.data()).filter((n) => n.tipo === 'dia-sem-aula').map((n) => n.data).sort());

    await caso('dia de atendimento sem aula: o sino pergunta "Tem certeza que não teve aula hoje?"', async () => {
      const { dias, ate } = await diasSemAulaEsperados();
      await pl.evaluate(() => verificarDiasSemAula());
      esperar(JSON.stringify(await avisosSemAula()) === JSON.stringify(dias), 'avisos: ' + JSON.stringify(await avisosSemAula()) + ' esperados: ' + JSON.stringify(dias));
      const conferido = await pl.evaluate(async () => (await db.collection('usuarios').doc(professorIdAtual).collection('configuracaoAgenda').doc('dados').get()).data().avisoSemAulaVerificadoAte);
      esperar(conferido === ate, 'não guardou o último dia conferido: ' + conferido);
      await pl.evaluate(() => abrirNotificacoesProfessor());
      await pl.waitForSelector('#lista-notificacoes .item-notificacao:has-text("Tem certeza que não teve aula")', { timeout: 5000 });
      await pl.click('#lista-notificacoes .btn-registrar-aula-esquecida');
      await pl.waitForSelector('#modal-marcar-aula:not(.modal-oculto)', { timeout: 3000 });
      esperar(dias.includes(await pl.inputValue('#marcar-data')), 'o "Registrar" não abriu no dia do aviso');
      await pl.evaluate(() => fecharMarcarAula());
      // Conferir de novo não repete a pergunta
      await pl.evaluate(() => verificarDiasSemAula());
      esperar((await avisosSemAula()).length === dias.length, 'perguntou de novo');
    });

    await caso('professor desliga e religa o aviso "não teve aula hoje?" em Configurações', async () => {
      await pl.click('#btn-aba-config');
      esperar(await pl.isChecked('#chk-aviso-dia-sem-aula'), 'o aviso não começa ligado');
      await pl.uncheck('#chk-aviso-dia-sem-aula');
      await pl.waitForFunction(async () => (await db.collection('usuarios').doc(professorIdAtual).collection('configuracaoAgenda').doc('dados').get()).data().avisoDiaSemAula === false, null, { timeout: 5000, polling: 300 });
      await pl.evaluate(async () => {
        const snap = await db.collection('usuarios').doc(professorIdAtual).collection('notificacoes').get();
        await Promise.all(snap.docs.map((d) => d.ref.delete()));
      });
      await diasSemAulaEsperados();
      await pl.evaluate(() => verificarDiasSemAula());
      esperar((await avisosSemAula()).length === 0, 'perguntou com o aviso desligado');
      await pl.check('#chk-aviso-dia-sem-aula');
      await pl.waitForSelector('#status-aviso-dia-sem-aula:has-text("ligado")', { timeout: 5000 });
      const salvo = await pl.evaluate(async () => (await db.collection('usuarios').doc(professorIdAtual).collection('configuracaoAgenda').doc('dados').get()).data());
      esperar(salvo.avisoDiaSemAula === true, 'não religou');
      await pl.reload();
      await pl.waitForFunction(() => typeof professorIdAtual !== 'undefined' && professorIdAtual && configAgendaAtual, null, { timeout: 10000 });
      esperar(await pl.isChecked('#chk-aviso-dia-sem-aula'), 'depois de recarregar, a opção não voltou ligada');
    });
    esperar(pl.erros.length === 0, 'erros: ' + pl.erros.join('; '));
    await ctxL.close();
  }

  console.log('\nCopiar as aulas de um dia para outro');
  {
    const ctxC = await h.novoContexto(browser);
    const pc = await h.novaPagina(ctxC);
    await h.cadastrar(pc, { tipo: 'professor', nome: 'Caio Copia', email: `caio-copia-${id}@t.com` });
    await pc.waitForURL('**/professor.html', { timeout: 10000 });
    await pc.waitForFunction(() => /^PROF-/.test(document.getElementById('codigo-professor').textContent), null, { timeout: 10000 });
    const codigoCaio = await pc.textContent('#codigo-professor');
    const ctxT = await h.novoContexto(browser);
    const ted = await h.novaPagina(ctxT);
    await h.cadastrar(ted, { tipo: 'aluno', nome: 'Ted', email: `ted-${id}@t.com`, codigo: codigoCaio });
    await ted.waitForURL('**/dicionario.html', { timeout: 10000 });
    await pc.waitForFunction(() => alunosCache.some((a) => a.nome === 'Ted'), null, { timeout: 10000 });
    // Uma terça com 2 aulas (Ted, do app, e Lia, sem app) e, na terça seguinte, um horário já ocupado
    await pc.click('#btn-aba-alunos');
    await pc.fill('#input-nome-sem-app', 'Lia');
    await pc.click('.secao-alunos-sem-app button:has-text("Adicionar aluno")');
    await pc.waitForFunction(() => alunosSemAppCache.some((a) => a.nome === 'Lia'), null, { timeout: 8000 });
    const dias = await pc.evaluate(async () => {
      const lia = alunosSemAppCache.find((a) => a.nome === 'Lia').id;
      const d = new Date(); d.setDate(d.getDate() + 2);
      const origem = chaveDataISO(d);
      const destino = (() => { const x = new Date(`${origem}T12:00:00`); x.setDate(x.getDate() + 7); return chaveDataISO(x); })();
      const depois = (() => { const x = new Date(`${origem}T12:00:00`); x.setDate(x.getDate() + 14); return chaveDataISO(x); })();
      const ted = alunosCache.find((a) => a.nome === 'Ted');
      await agendarAula(professorIdAtual, origem, '14:00', '15:00', 'online', ted.id, 'Ted', false, 'en', 'agendada');
      await agendarAula(professorIdAtual, origem, '16:30', '17:30', 'presencial', lia, 'Lia', false, 'en', 'agendada', false, true);
      await agendarAula(professorIdAtual, destino, '16:00', '17:00', 'online', ted.id, 'Ted', false, 'en', 'agendada');
      await new Promise((r) => { const t = setInterval(() => { if (aulasCache.length >= 3) { clearInterval(t); r(); } }, 100); });
      return { origem, destino, depois };
    });

    await caso('professor copia as aulas de uma terça para a próxima (e a seguinte); horário ocupado é pulado', async () => {
      await pc.click('#btn-aba-agenda');
      await pc.evaluate((d) => { diaSelecionadoProfessor = d; mesCalendarioProfessor = new Date(`${d}T12:00:00`); mesCalendarioProfessor.setDate(1); montarCalendarioProfessor(); }, dias.origem);
      await pc.click('#btn-copiar-aulas-dia');
      await pc.waitForSelector('#modal-copiar-aulas:not(.modal-oculto) .item-copiar-aula >> nth=1', { timeout: 5000 });
      esperar((await pc.$$('.item-copiar-aula input:checked')).length === 2, 'as aulas não vieram marcadas');
      esperar((await pc.inputValue('#copiar-para')) === dias.destino, 'o destino não sugeriu a mesma terça da semana seguinte');
      await pc.selectOption('#copiar-semanas', '1');
      esperar(/4 aulas/.test(await pc.textContent('#resumo-copiar')), 'resumo: ' + await pc.textContent('#resumo-copiar'));
      await pc.click('#btn-confirmar-copiar');
      await pc.waitForSelector('#status-copiar-aulas:has-text("3 aulas copiadas")', { timeout: 15000 });
      esperar(/16:30 Lia \(bate com a aula de Ted às 16:00\)/.test(await pc.textContent('#status-copiar-aulas')), 'não explicou a aula pulada: ' + await pc.textContent('#status-copiar-aulas'));
      const copiadas = await pc.evaluate((ds) => aulasCache.filter((a) => [ds.destino, ds.depois].includes(a.data) && a.status === 'agendada')
        .map((a) => `${a.data === ds.destino ? 'D1' : 'D2'} ${a.horaInicio} ${a.alunoNome} ${a.modalidade} ${a.horaFim}${a.foraDaGrade ? ' fora' : ''}`).sort(), dias);
      esperar(JSON.stringify(copiadas) === JSON.stringify(['D1 14:00 Ted online 15:00', 'D1 16:00 Ted online 17:00', 'D2 14:00 Ted online 15:00', 'D2 16:30 Lia presencial 17:30 fora']),
        'aulas: ' + JSON.stringify(copiadas));
      await pc.click('#modal-copiar-aulas .btn-fechar-modal');
    });

    await caso('o aluno do app recebe um aviso só com as aulas copiadas', async () => {
      await ted.waitForFunction(() => notificacoesCache.some((n) => n.tipo === 'aula-marcada' && /2 aulas/.test(n.texto)), null, { timeout: 8000 });
      const avisos = await ted.evaluate(() => notificacoesCache.filter((n) => n.tipo === 'aula-marcada').length);
      esperar(avisos === 1, `recebeu ${avisos} avisos`);
    });

    await caso('copiar para o mesmo dia ou para um dia que já passou é recusado', async () => {
      await pc.click('#btn-copiar-aulas-dia');
      await pc.fill('#copiar-para', dias.origem);
      await pc.click('#btn-confirmar-copiar');
      await pc.waitForSelector('#status-copiar-aulas:has-text("mesmo dia")', { timeout: 3000 });
      await pc.fill('#copiar-para', '2020-01-07');
      await pc.click('#btn-confirmar-copiar');
      await pc.waitForSelector('#status-copiar-aulas:has-text("ainda vai chegar")', { timeout: 3000 });
      await pc.click('#modal-copiar-aulas .btn-fechar-modal');
    });
    esperar(pc.erros.length === 0 && ted.erros.length === 0, 'erros: ' + [...pc.erros, ...ted.erros].join('; '));
    await ctxC.close(); await ctxT.close();
  }

  console.log('\nConta');
  await caso('aluno com Google exclui a conta (sem pedir senha) e o cadastro some', async () => {
    const ctx = await h.novoContexto(browser); const p = await h.novaPagina(ctx);
    await h.cadastrar(p, { tipo: 'aluno', nome: 'Edu', email: `edu-${id}@t.com`, codigo });
    await p.waitForURL('**/dicionario.html', { timeout: 10000 }); await p.waitForSelector('#input-palavra-en'); await dormir(1000);
    await p.click('button:has-text("Meu perfil")');
    esperar(!(await p.$('input[type=password]')), 'pediu senha para excluir a conta');
    await p.click('button:has-text("Excluir minha conta")');
    await p.waitForURL('**/index.html', { timeout: 10000, waitUntil: 'commit' }).catch(() => {}); await p.waitForSelector('button:has-text("Entrar com Google")');
    await p.click('button:has-text("Entrar com Google")');
    await p.waitForSelector('#form-cadastro:not(.oculto)', { timeout: 8000 });
    esperar(!p.url().includes('dicionario'), 'entrou numa conta excluída');
    await ctx.close();
  });

  const erros = [...aluno.erros, ...prof.erros];
  await caso('nenhum erro de JavaScript nas páginas', async () => { esperar(erros.length === 0, erros.slice(0, 3).join(' | ')); });

  h.resumo();
  await browser.close();
  servidor.close();
  process.exit(h.falhas.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
