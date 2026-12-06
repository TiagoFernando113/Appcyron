/* Esta pagina nao roda dentro da pagina de ninguem. Emoldurada, um site de
   fora poria um botao falso por cima e faria o dono clicar no de baixo sem
   ver. O GitHub Pages nao deixa mandar o cabecalho que proibe isso, entao a
   recusa e' aqui. */
if (window.top !== window.self) {
  document.documentElement.innerHTML = "";
  throw new Error("o Painel CYRON nao abre dentro de outra pagina");
}

const BOT = "https://top-best-discord-bot.fly.dev";
const FUNCAO = "https://mslzcjqkfeivuavfxwli.supabase.co/functions/v1/cyron-entrar";
const CLIENT_ID = "1498142929041096856";
/* O Discord devolve o login para esta própria página (sem a query). É este
   endereço que precisa estar cadastrado em OAuth2 -> Redirects do app. */
const VOLTA = (location.origin + location.pathname).replace(/index\.html$/, "");
/* Sem o ao vivo (conexão caiu, rede bloqueia WebSocket), a página volta a
   perguntar de tempos em tempos -- devagar, porque é só a rede de segurança. */
const POLL_MS = 4000;
const AO_VIVO = BOT.replace(/^http/, "ws") + "/visao/ao-vivo";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
/* localStorage, e NAO sessionStorage. No celular o login vai para o discord.com
   e volta num contexto novo (aba/Custom Tab reaberta, ou o PWA reabrindo): o
   sessionStorage daquela ida nao sobrevive, entao o estado do OAuth sumia e a
   pagina mandava entrar de novo em loop. localStorage sobrevive ao pulo e ainda
   mantem o dono logado quando reabre o app. O token aqui so' le o perfil (quem
   e' voce); o token do bot nunca passa por aqui. */
const guardar = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) { /* modo privado */ } };
const ler = (k) => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } };

let token = ler("cyron-visao-token");
const E = { servidores: [], g: "", canais: [], c: "", canal: null, msgs: [], timer: null, carregando: false, modo: "servidor", leituras: {} };
const V = { ws: null, pronto: false, espera: 2000, desistiu: false };

/* ---------------- entrar e sair ---------------- */

function sortear() {
  const b = new Uint8Array(16); crypto.getRandomValues(b);
  return Array.from(b, (n) => n.toString(16).padStart(2, "0")).join("");
}
function entrar() {
  const estado = sortear();
  guardar("cyron-estado", estado);
  if (ler("cyron-estado") !== estado) return alert("Seu navegador está bloqueando o armazenamento da aba. Saia do modo privado.");
  location.href = "https://discord.com/oauth2/authorize?client_id=" + CLIENT_ID +
    "&response_type=code&scope=identify&state=" + estado + "&redirect_uri=" + encodeURIComponent(VOLTA);
}
function telaEntrar(texto) {
  $("entrar").hidden = false;
  if (texto) $("entrar-txt").textContent = texto;
}
async function sair() {
  const t = token;
  token = ""; guardar("cyron-visao-token", null);
  pararPoll();
  /* Dois avisos, e os dois valem sozinhos: o bot esquece o login na hora (ele
     lembra por alguns minutos para nao perguntar ao Discord a cada pedido), e
     o Discord cancela o login de vez. */
  if (t) await fetch(BOT + "/visao/sair", { method: "POST", headers: { Authorization: "Bearer " + t } }).catch(() => {});
  if (t) await fetch(FUNCAO, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revogar: t }) }).catch(() => {});
  location.replace(location.pathname);
}

/* ---------------- o bot ---------------- */

async function api(caminho, opc = {}) {
  const r = await fetch(BOT + caminho, Object.assign({}, opc, {
    headers: Object.assign({ Authorization: "Bearer " + token }, opc.body ? { "Content-Type": "application/json" } : {}),
  }));
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { token = ""; guardar("cyron-visao-token", null); telaEntrar("Seu login expirou. Entre de novo."); throw new Error("login"); }
  if (r.status === 403 && caminho === "/visao/eu") { telaEntrar("Esta conta do Discord não é dona da CYRON. Entre com a conta que opera o bot."); throw new Error("dono"); }
  if (!r.ok) {
    /* O status e o corpo vão junto: o envio precisa saber se foi o código
       (errado, pedir, criar, travado) para reabrir a janela certa. */
    const e = new Error(j.erro || ("erro " + r.status));
    e.status = r.status; e.dados = j;
    throw e;
  }
  return j;
}

/* ---------------- texto do Discord ---------------- */

/* Tudo o que esta tela desenha de uma mensagem foi escrito por um estranho:
   qualquer um instala a CYRON no proprio servidor, ou manda DM pra ela, e o
   texto dele aparece aqui -- na pagina que guarda o SEU login. Tres regras:

   1. Endereco de fora so' entra em href/src se for http(s) (urlSegura).
   2. Pedaco de HTML ja' montado vai para o cofre e deixa so' uma marca no
      texto. As regras seguintes nao enxergam o que esta no cofre, entao
      nenhuma consegue mexer DENTRO de uma tag pronta.
   3. O que vai dentro de um atributo nunca contem marca do cofre.

   A regra 2 nasceu de um furo de verdade: o texto
       [x](https://a/(https://b/onmouseover=...//)
   virava um link, e a regra seguinte ("endereco solto vira link") achava o
   segundo endereco DENTRO do href do primeiro e punha outra tag ali. A aspa
   dela fechava o href, e o resto do endereco virava atributo: onmouseover,
   com codigo de quem escreveu a mensagem. */

const urlSegura = (u) => (/^https?:\/\/\S+$/i.test(String(u == null ? "" : u)) ? esc(u) : "");
const corSegura = (c) => (/^#[0-9a-f]{3,8}$/i.test(String(c == null ? "" : c)) ? String(c) : "");

/* As marcas do cofre: dois caracteres de uso privado, que eu tiro do texto
   antes de comecar. Depois disso, toda marca que existe fui eu que pus. */
const MARCA_DO_COFRE = /[]/g;

function fmt(texto, nomes) {
  nomes = nomes || {};
  const nu = nomes.u || {}, nc = nomes.c || {}, nr = nomes.r || {};
  const cofre = [];
  const guardarHtml = (html) => "" + (cofre.push(html) - 1) + "";
  const men = (dentro) => guardarHtml('<span class="men">' + dentro + "</span>");
  const link = (url, dentro) => guardarHtml('<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + dentro + "</a>");
  /* So' tags sem atributo: nao ha' o que quebrar nelas. */
  const marcas = (t) => t
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/__([^_\n]+)__/g, "<u>$1</u>")
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, "$1<i>$2</i>")
    /* _itálico_ do Discord; nome_com_traço continua como está. */
    .replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, "$1<i>$2</i>")
    .replace(/~~([^~\n]+)~~/g, "<s>$1</s>");

  let s = esc(String(texto == null ? "" : texto).replace(MARCA_DO_COFRE, ""));
  s = s.replace(/```(?:[a-z]+\n)?([\s\S]*?)```/g, (m, c) => guardarHtml("<pre>" + c + "</pre>"));
  s = s.replace(/`([^`\n]+)`/g, (m, c) => guardarHtml("<code>" + c + "</code>"));
  /* A menção de pessoa abre o perfil dela (o id só tem números). */
  s = s.replace(/&lt;@!?(\d+)&gt;/g, (m, id) => guardarHtml('<span class="men" data-u="' + id + '">@' + esc(nu[id] || "usuário") + "</span>"));
  s = s.replace(/&lt;@&amp;(\d+)&gt;/g, (m, id) => men("@" + esc(nr[id] || "cargo")));
  s = s.replace(/&lt;#(\d+)&gt;/g, (m, id) => men("#" + esc(nc[id] || canalPeloId(id) || "canal")));
  s = s.replace(/&lt;(a?):(\w{2,32}):(\d{15,25})&gt;/g, (m, a, n, id) => guardarHtml(
    '<img class="emo" alt=":' + n + ':" title=":' + n + ':" src="https://cdn.discordapp.com/emojis/' + id + "." + (a ? "gif" : "png") + '?size=48">'));
  /* Os enderecos param em espaco, em "<" e em marca do cofre (regra 3). */
  s = s.replace(/\[([^\]\n]+)\]\(&lt;(https?:\/\/[^\s)]+?)&gt;\)|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (m, t1, u1, t2, u2) => link(u1 || u2, marcas(t1 || t2)));
  s = s.replace(/&lt;(https?:\/\/[^\s<]+?)&gt;/g, (m, url) => link(url, url));
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+)/g, (m, antes, url) => antes + link(url, url));
  s = s.replace(/@everyone|@here/g, (m) => men(m));
  s = marcas(s);
  s = s.replace(/^-# (.*)$/gm, "<small>$1</small>");
  s = s.replace(/^&gt; (.*)$/gm, "<q>$1</q>");
  /* Cofre dentro de cofre (um codigo dentro do texto de um link): abre ate'
     nao sobrar marca. O que sobrar depois disso some. */
  for (let i = 0; i < 4 && s.indexOf("") >= 0; i++) s = s.replace(/(\d+)/g, (m, k) => cofre[+k] || "");
  return s.replace(MARCA_DO_COFRE, "");
}
const soEmoji = (t) => !!t && /^(\s|<a?:\w{2,32}:\d{15,25}>|\p{Extended_Pictographic}|‍|️)+$/u.test(t);
const canalPeloId = (id) => (E.canais.find((c) => c.id === id) || {}).nome || "";

function hora(ms) {
  const d = new Date(ms), hoje = new Date();
  const hh = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === hoje.toDateString()) return "Hoje às " + hh;
  const ontem = new Date(hoje); ontem.setDate(hoje.getDate() - 1);
  if (d.toDateString() === ontem.toDateString()) return "Ontem às " + hh;
  return d.toLocaleDateString("pt-BR") + " " + hh;
}

function htmlCartao(c) {
  const corOk = corSegura(c.cor), url = urlSegura(c.url), imagem = urlSegura(c.imagem), miniatura = urlSegura(c.miniatura);
  const cor = corOk ? ' style="border-left-color:' + corOk + '"' : "";
  const titulo = c.titulo ? (url ? '<a class="ct" href="' + url + '" target="_blank" rel="noopener noreferrer">' + fmt(c.titulo) + "</a>" : '<div class="ct">' + fmt(c.titulo) + "</div>") : "";
  return '<div class="card"' + cor + '><div class="e">' +
    (c.autor ? '<div class="ca">' + esc(c.autor) + "</div>" : "") + titulo +
    (c.texto ? '<div class="txt">' + fmt(c.texto) + "</div>" : "") +
    (c.campos || []).map((f) => '<div class="cf"><b>' + fmt(f.nome) + '</b><div class="txt">' + fmt(f.valor) + "</div></div>").join("") +
    (imagem ? '<a href="' + imagem + '" target="_blank" rel="noopener noreferrer"><img class="img" loading="lazy" src="' + imagem + '" alt=""></a>' : "") +
    (c.rodape ? '<div class="cr">' + esc(c.rodape) + "</div>" : "") +
    "</div>" + (miniatura ? '<img class="mini" loading="lazy" src="' + miniatura + '" alt="">' : "") + "</div>";
}

function htmlAnexo(a) {
  const u = urlSegura(a.url);
  if (!u) return "";
  if (/^image\//.test(a.tipo)) return '<a href="' + u + '" target="_blank" rel="noopener noreferrer"><img class="anexo" loading="lazy" src="' + u + '" alt="' + esc(a.nome) + '"></a>';
  if (/^video\//.test(a.tipo)) return '<video class="anexo" controls preload="metadata" src="' + u + '"></video>';
  if (/^audio\//.test(a.tipo)) return '<audio controls preload="none" src="' + u + '"></audio>';
  return '<a class="arq" href="' + u + '" target="_blank" rel="noopener noreferrer">📎 ' + esc(a.nome) + "</a>";
}

/* A linha curta de "respondendo a": sem marcação crua. A cópia do espelho não
   tem texto -- a frase dela mora no cartão. */
function previa(m) {
  const base = m.texto || (m.cartoes[0] ? m.cartoes[0].texto.split("\n")[0] : "") || (m.anexos.length || m.figurinhas.length ? "[anexo]" : "");
  return base.replace(/<@!?(\d+)>/g, (x, id) => "@" + ((m.nomes.u || {})[id] || "usuário"))
    .replace(/<a?:(\w+):\d+>/g, ":$1:").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_~`]/g, "").slice(0, 80);
}

/* Um botão como o do Discord, só para ver (o app não toca por ninguém). */
function htmlBotao(b) {
  const est = { 1: " pri", 3: " ok", 4: " perigo", 5: " link" }[b.estilo] || "";
  const emo = b.emoji ? (b.emoji.url && urlSegura(b.emoji.url) ? '<img class="emo" alt="" src="' + urlSegura(b.emoji.url) + '">' : esc(b.emoji.texto || "")) : "";
  const dentro = emo + (b.rotulo ? " " + esc(b.rotulo) : "");
  if (b.lista) return '<span class="bt-ch lista">' + esc(b.rotulo || "Escolher…") + " ▾</span>";
  if (b.url && urlSegura(b.url)) return '<a class="bt-ch' + est + '" href="' + urlSegura(b.url) + '" target="_blank" rel="noopener noreferrer">' + dentro + " ↗</a>";
  return '<span class="bt-ch' + est + (b.desligado ? " off" : "") + '">' + dentro + "</span>";
}

/* Os componentes (botões, menus e os cartões novos do Discord). */
function htmlComponentes(blocos, nomes) {
  return (blocos || []).map((b) => {
    if (b.tipo === "botoes") return '<div class="bts">' + b.itens.map(htmlBotao).join("") + "</div>";
    if (b.tipo === "texto") return '<div class="txt">' + fmt(b.texto, nomes) + "</div>";
    if (b.tipo === "secao") {
      const mini = urlSegura(b.miniatura);
      return '<div class="secao"><div class="txt">' + fmt(b.texto, nomes) + "</div>" +
        (mini ? '<img class="mini" loading="lazy" src="' + mini + '" alt="">' : b.botao ? htmlBotao(b.botao) : "") + "</div>";
    }
    if (b.tipo === "imagens") return '<div class="galeria">' + b.urls.map(urlSegura).filter(Boolean).map((u) => '<img loading="lazy" src="' + u + '" alt="">').join("") + "</div>";
    if (b.tipo === "linha") return '<hr class="sep">';
    if (b.tipo === "cartao") {
      const cor = corSegura(b.cor);
      return '<div class="card v2"' + (cor ? ' style="border-left-color:' + cor + '"' : "") + '><div class="e">' + htmlComponentes(b.blocos, nomes) + "</div></div>";
    }
    return "";
  }).join("");
}

/* "↪ Fulano usou /help": a resposta não aparece mais caída do nada. */
function htmlOrigem(i) {
  if (!i) return "";
  const quem = esc(i.quem || "alguém");
  const oque = i.tipo === "comando" ? "usou <b>/" + esc(i.comando || "comando") + "</b>"
    : i.tipo === "botao" ? "tocou num botão" : i.tipo === "formulario" ? "mandou um formulário" : "usou a CYRON";
  return '<div class="resp">↪ ' + quem + " " + oque + "</div>";
}

function htmlMensagem(m, anterior) {
  const cabeca = !anterior || anterior.autor.id !== m.autor.id || anterior.autor.nome !== m.autor.nome ||
    m.quando - anterior.quando > 5 * 60 * 1000 || m.responde || m.interacao;
  /* Gente de verdade (não a cópia do espelho) abre o perfil no toque. */
  const perfil = !m.autor.webhook && /^\d{15,25}$/.test(String(m.autor.id || "")) ? ' data-u="' + m.autor.id + '"' : "";
  const soCartao = !m.texto && m.editada;
  const resp = m.responde ? E.msgs.find((x) => x.id === m.responde) : null;
  const avatar = urlSegura(m.autor.avatar);
  return '<div class="msg' + (cabeca ? " cabeca" : "") + '" data-id="' + esc(m.id) + '">' +
    '<div class="av"' + perfil + ">" + (avatar ? '<img loading="lazy" src="' + avatar + '" alt="">' : "") + "</div>" +
    '<div class="corpo">' +
    (m.responde ? '<div class="resp">↪ ' + (resp ? esc(resp.autor.nome) + ": " + esc(previa(resp)) : "respondendo a uma mensagem") + "</div>" : "") +
    htmlOrigem(m.interacao) +
    (cabeca ? '<div class="lin1"><b' + perfil + ">" + esc(m.autor.nome) + "</b>" + (m.autor.bot || m.autor.webhook ? '<span class="selo">' + (m.autor.webhook ? "APP" : "BOT") + "</span>" : "") +
      '<span class="hora">' + hora(m.quando) + (soCartao ? " · (editada)" : "") + "</span></div>" : "") +
    (m.texto ? '<div class="txt' + (soEmoji(m.texto) ? " so-emoji" : "") + '">' + fmt(m.texto, m.nomes) + (m.editada ? ' <small class="hora">(editada)</small>' : "") + "</div>" : "") +
    (m.anexos || []).map(htmlAnexo).join("") +
    htmlLerCalendario(m) +
    (m.figurinhas || []).filter((f) => urlSegura(f.url) && !/\.json(\?|$)/.test(f.url)).map((f) => '<img class="fig" loading="lazy" src="' + urlSegura(f.url) + '" alt="' + esc(f.nome) + '" title="' + esc(f.nome) + '">').join("") +
    (m.cartoes || []).map(htmlCartao).join("") +
    htmlComponentes(m.componentes, m.nomes) +
    "</div></div>";
}

/* "Ler calendário": a mensagem com print do calendário do jogo ganha o botão;
   a CYRON lê os prints (o motor no bot) e a leitura aparece embaixo, como um
   cartão. Fica guardada em E.leituras: o canal é redesenhado a cada poucos
   segundos, e a leitura não pode sumir no meio. O dono não é ADM no TOP, e o
   comando de Apps do Discord só aparece para ADM -- por isso o app. */
function htmlLerCalendario(m) {
  /* Só com id de verdade do Discord (só números): o id vai para um atributo,
     e o botão é a única tag de botão que esta tela desenha numa mensagem. */
  if (!/^\d{15,25}$/.test(String(m.id || "")) || !(m.anexos || []).some((a) => /^image\//.test(a.tipo))) return "";
  const leitura = (E.leituras || {})[m.id];
  const rotulo = leitura === "lendo" ? "📅 Lendo os prints…" : leitura ? "📅 Ler de novo" : "📅 Ler calendário";
  return '<button class="ler-cal" data-ler="' + esc(m.id) + '"' + (leitura === "lendo" ? " disabled" : "") + ">" + rotulo + "</button>" +
    (leitura && leitura !== "lendo" ? (leitura.erro ? '<div class="erro">' + esc(leitura.erro) + "</div>"
      : htmlCartao({ titulo: leitura.titulo, texto: leitura.corpo, rodape: leitura.rodape, cor: "#c8962e" })) : "");
}

async function lerCalendario(id) {
  if (E.leituras[id] === "lendo") return;
  E.leituras[id] = "lendo";
  desenharMensagens("parado");
  try {
    E.leituras[id] = await api("/visao/calendario", { method: "POST", body: JSON.stringify({ c: E.c, m: id }) });
  } catch (e) {
    E.leituras[id] = { erro: e.message === "login" || e.message === "dono" ? "Entre de novo para ler." : e.message };
  }
  desenharMensagens("parado");
}

/* ---------------- telas ---------------- */

function mostrarColuna(qual) {
  for (const [id, k] of [["col-s", "s"], ["col-c", "c"], ["col-m", "m"]]) $(id).classList.toggle("ativa", k === qual);
}

/* O "voltar" do celular (gesto ou tecla) NÃO pode sair para a página de login
   do Discord, que fica no histórico do navegador atrás do app depois do login.
   Aqui ele vira o mesmo "←" de cima: mensagens → canais → servidores. Na lista
   de servidores, fica (não sai). Repomos uma "trava" no histórico a cada volta,
   então o voltar nunca alcança a página do Discord. */
let travaArmada = false;
function armarVoltar() {
  if (travaArmada) return;
  travaArmada = true;
  try { history.pushState({ cyron: "app" }, ""); } catch (e) { /* sem History API */ }
  window.addEventListener("popstate", aoVoltar);
}
function aoVoltar() {
  /* Repõe a trava: o próximo voltar também é tratado aqui, nunca no Discord. */
  try { history.pushState({ cyron: "app" }, ""); } catch (e) {}
  if (!matchMedia("(max-width: 820px)").matches) return; // no PC as colunas ficam juntas
  if ($("col-m").classList.contains("ativa") && (E.modo === "painel" || E.modo === "ia")) {
    mostrarColuna("s"); // o painel abre direto na coluna larga; volta para a lista
  } else if ($("col-m").classList.contains("ativa") && (E.c || E.canal)) {
    pararPoll(); E.c = ""; avisarCanalAoVivo(); mostrarColuna("c");
  } else if ($("col-c").classList.contains("ativa")) {
    mostrarColuna("s");
  }
  /* Na coluna de servidores: fica onde está (a trava já foi reposta). */
}

function desenharServidores() {
  const topo = '<div class="srv' + (E.g === "painel" ? " atual" : "") + '" data-g="painel">' +
    '<div class="ic">📊</div><div class="nm"><b>Painel do dono</b><small>números da CYRON</small></div></div>' +
    '<div class="srv' + (E.g === "privado" ? " atual" : "") + '" data-g="privado">' +
    '<div class="ic">✉️</div><div class="nm"><b>Mensagens privadas</b><small>quem fala com a CYRON</small></div></div>' +
    '<div class="srv' + (E.g === "ia" ? " atual" : "") + '" data-g="ia">' +
    '<div class="ic">🧠</div><div class="nm"><b>IA do privado</b><small>números e memória da IA</small></div></div>' +
    '<div class="sep"></div>';
  $("lista-s").innerHTML = topo + (E.servidores.length ? E.servidores.map((s) =>
    '<div class="srv' + (s.id === E.g ? " atual" : "") + '" data-g="' + esc(s.id) + '"><div class="ic">' +
    (urlSegura(s.icone) ? '<img loading="lazy" src="' + urlSegura(s.icone) + '" alt="">' : esc((s.nome || "?").trim().charAt(0).toUpperCase())) +
    '</div><div class="nm"><b>' + esc(s.nome) + "</b><small>" + milhar(s.membros) + " membros</small></div></div>").join("")
    : '<div class="vazio">A CYRON ainda não está em nenhum servidor (ou acabou de ligar).</div>');
}

function desenharCanais() {
  let html = '<div class="ch stats-ch' + (E.c === "__stats__" ? " atual" : "") + '" data-c="__stats__" title="Os números deste servidor">' +
    '<span class="h">📊</span><span class="n">Visão geral</span></div>', catAtual = null;
  for (const c of E.canais) {
    if (c.categoria !== catAtual) { catAtual = c.categoria; if (catAtual) html += '<div class="cat">' + esc(catAtual) + "</div>"; }
    html += '<div class="ch' + (c.id === E.c ? " atual" : "") + '" data-c="' + esc(c.id) + '" title="' + esc(c.topico) + '">' +
      '<span class="h">' + (c.tipo === "avisos" ? "📢" : "#") + '</span><span class="n">' + esc(c.nome) + "</span>" +
      (!c.ler ? '<span class="tr" title="A CYRON não lê este canal">🔒</span>' : !c.escrever ? '<span class="tr" title="A CYRON não pode falar aqui">🔇</span>' : "") + "</div>";
  }
  $("lista-c").innerHTML = html || '<div class="vazio">Nenhum canal de texto.</div>';
}

function desenharPrivados() {
  $("lista-c").innerHTML = E.canais.length ? E.canais.map((c) =>
    '<div class="srv' + (c.id === E.c ? " atual" : "") + '" data-c="' + esc(c.id) + '"><div class="ic redondo">' +
    (urlSegura(c.avatar) ? '<img loading="lazy" src="' + urlSegura(c.avatar) + '" alt="">' : esc((c.nome || "?").trim().charAt(0).toUpperCase())) +
    '</div><div class="nm"><b>' + esc(c.nome) + "</b></div></div>").join("")
    : '<div class="vazio">Ninguém falou no privado da CYRON ainda. Quando alguém mandar DM pra ela, a conversa aparece aqui.</div>';
}

/* Redesenha a coluna do meio conforme a tela aberta: canais de um servidor, ou
   as conversas do privado. */
function desenharMeio() { E.modo === "privado" ? desenharPrivados() : desenharCanais(); }

function desenharMensagens(manterPosicao) {
  const rolo = $("rolo-m"), antesAltura = rolo.scrollHeight, antesTopo = rolo.scrollTop;
  const pertoDoFim = rolo.scrollHeight - rolo.scrollTop - rolo.clientHeight < 120;
  $("msgs").innerHTML = (E.msgs.length >= 50 ? '<button class="mais" id="bt-mais">Carregar anteriores</button>' : "") +
    (E.msgs.length ? E.msgs.map((m, i) => htmlMensagem(m, E.msgs[i - 1])).join("") : '<div class="vazio">Nenhuma mensagem aqui ainda.</div>');
  if (manterPosicao === "topo") rolo.scrollTop = rolo.scrollHeight - antesAltura + antesTopo;
  else if (manterPosicao !== "parado" || pertoDoFim) rolo.scrollTop = rolo.scrollHeight;
  const mais = $("bt-mais"); if (mais) mais.onclick = carregarAnteriores;
}

function erroNa(lugar, e) { if (e.message !== "login" && e.message !== "dono") $(lugar).innerHTML = '<div class="erro">' + esc(e.message) + "</div>"; }

async function abrirServidor(g, semRolar) {
  /* A coluna de canais some só no painel (no PC); em servidor e privado ela volta. */
  $("app").classList.toggle("so-painel", g === "painel" || g === "ia");
  if (g === "painel") return abrirPainel();
  if (g === "ia") return abrirIA();
  if (g === "privado") return abrirPrivado(semRolar);
  E.modo = "servidor";
  E.g = g; E.c = ""; E.canais = []; pararPoll(); avisarCanalAoVivo();
  desenharServidores();
  const s = E.servidores.find((x) => x.id === g);
  $("nome-s").textContent = s ? s.nome : "";
  $("lista-c").innerHTML = '<div class="vazio">Carregando…</div>';
  if (!semRolar) mostrarColuna("c");
  try { const j = await api("/visao/canais?g=" + encodeURIComponent(g)); E.canais = j.canais || []; desenharCanais(); }
  catch (e) { erroNa("lista-c", e); }
}

/* As conversas no privado (DM) do bot. Cada conversa vira um "canal" que o
   resto da tela ja' sabe abrir -- so' que com foto de gente e sempre liberado
   para ler e responder (a CYRON manda na propria DM). */
async function abrirPrivado(semRolar) {
  E.modo = "privado"; E.g = "privado"; E.c = ""; E.canais = []; pararPoll(); avisarCanalAoVivo();
  desenharServidores();
  $("nome-s").textContent = "Mensagens privadas";
  $("lista-c").innerHTML = '<div class="vazio">Carregando…</div>';
  if (!semRolar) mostrarColuna("c");
  try {
    const j = await api("/visao/privado");
    E.canais = (j.conversas || []).map((p) => ({ id: p.id, nome: p.nome, avatar: p.avatar, usuario: p.usuario, tipo: "privado", ler: true, escrever: true }));
    desenharPrivados();
  } catch (e) { erroNa("lista-c", e); }
}

/* ---------------- painel do dono ---------------- */

const emK = (n) => { n = Number(n) || 0; return n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : String(n); };
const milhar = (n) => (Number(n) || 0).toLocaleString("pt-BR");
const reais = (v) => "R$ " + (Number(v) || 0).toFixed(2).replace(".", ",");
const dataCurta = (ms) => { const d = new Date(ms); return String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0"); };
/* O bot manda o dia como "2026-11-09" (UTC). Na tela: "seg 09/11". Lido em
   UTC de propósito — new Date("2026-11-09") em Brasília cairia no dia 8. */
const SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
function diaCurto(iso, comSemana) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  if (!m) return String(iso || "");
  const dm = m[3] + "/" + m[2];
  return comSemana ? SEMANA[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()] + " " + dm : dm;
}
/* As línguas como quem as fala escreve — "zh" e "tl" não dizem nada a ninguém. */
const IDIOMA_NOME = {
  pt: "🇧🇷 Português", en: "🇬🇧 English", es: "🇪🇸 Español", ko: "🇰🇷 한국어", ja: "🇯🇵 日本語",
  "zh-CN": "🇨🇳 中文", zh: "🇨🇳 中文", de: "🇩🇪 Deutsch", fr: "🇫🇷 Français", it: "🇮🇹 Italiano",
  ru: "🇷🇺 Русский", ar: "🇸🇦 العربية", tr: "🇹🇷 Türkçe", id: "🇮🇩 Bahasa Indonesia", th: "🇹🇭 ไทย",
  vi: "🇻🇳 Tiếng Việt", pl: "🇵🇱 Polski", nl: "🇳🇱 Nederlands", tl: "🇵🇭 Filipino", hi: "🇮🇳 हिन्दी",
  uk: "🇺🇦 Українська", "zh-TW": "🏮 繁體中文", ms: "🇲🇾 Bahasa Melayu",
};
/* Seta de tendência: verde pra cima, vermelho pra baixo. É o que faz um número
   dizer alguma coisa — "4.8k" sozinho não diz se é bom. */
function tendencia(agora, antes) {
  agora = Number(agora) || 0; antes = Number(antes) || 0;
  if (!antes) return agora ? '<span class="t-nov">novo</span>' : "";
  const p = Math.round(((agora - antes) / antes) * 100);
  if (!p) return '<span class="t-igual">= igual</span>';
  return '<span class="t-' + (p > 0 ? "up" : "dn") + '">' + (p > 0 ? "▲" : "▼") + " " + Math.abs(p) + "%</span>";
}
/* "Subiu QUANTO": a diferença em número, que é o que se lê de um dia pro
   outro. Porcentagem contra um dia só mente — de 40 para 1.180 dá "▲ 2850%",
   que não diz nada que o "+1.140" não diga melhor. */
function diferenca(agora, antes) {
  const d = (Number(agora) || 0) - (Number(antes) || 0);
  if (!d) return '<span class="t-igual">= igual</span>';
  return '<span class="t-' + (d > 0 ? "up" : "dn") + '">' + (d > 0 ? "▲ +" : "▼ −") + milhar(Math.abs(d)) + "</span>";
}

/* O painel do dono: os mesmos números do /admin, mas em tela web — com gráfico
   de verdade e tabela com busca. Abre na coluna principal (a larga).

   Recarregar não apaga a tela: os números de antes ficam até os novos
   chegarem, e a rolagem fica onde estava. Antes, ⟳ piscava "Carregando…" e
   jogava a pessoa de volta pro topo. */
async function abrirPainel(recarregando) {
  E.modo = "painel"; E.g = "painel"; E.c = ""; E.canal = null; pararPoll(); avisarCanalAoVivo();
  $("app").classList.add("so-painel");
  desenharServidores();
  $("nome-s").textContent = "Painel do dono";
  $("nome-c").textContent = "📊 Painel do dono";
  $("aovivo").hidden = true;
  $("escrever").hidden = true;
  if (!(recarregando && E.painel)) $("msgs").innerHTML = '<div class="vazio">Carregando…</div>';
  mostrarColuna("m");
  const rolo = $("rolo-m"), topo = rolo.scrollTop;
  try {
    E.painel = await api("/visao/admin/numeros");
    E.painelEm = Date.now();
    E.painelFiltro = E.painelFiltro || ""; E.painelOrdem = E.painelOrdem || "traducoes";
    desenharPainel();
    rolo.scrollTop = recarregando ? topo : 0;
  } catch (e) { erroNa("msgs", e); }
}

/* ---------------- 🧠 a IA do privado ----------------

   O dono (05/12/2026): "uma aba no app da CYRON com os dados do privado... e
   onde eu posso ter acesso aos dados guardados dela, tudo que preciso de
   ferramentas para administrar". Os números de hoje e dos 14 dias (quanto
   saiu da IA, das respostas prontas e da memória), liga/desliga e o teto por
   pessoa, e a memória: buscar, corrigir, apagar e ensinar.

   A memória guarda perguntas que ESTRANHOS fizeram no privado: tudo o que
   vem dela passa por esc() e só vira texto. */
async function abrirIA(recarregando) {
  E.modo = "ia"; E.g = "ia"; E.c = ""; E.canal = null; pararPoll(); avisarCanalAoVivo();
  $("app").classList.add("so-painel");
  desenharServidores();
  $("nome-s").textContent = "IA do privado";
  $("nome-c").textContent = "🧠 IA do privado";
  $("aovivo").hidden = true; $("escrever").hidden = true; $("bt-perfil").hidden = true;
  if (!(recarregando && E.ia)) $("msgs").innerHTML = '<div class="vazio">Carregando…</div>';
  mostrarColuna("m");
  try {
    const [ia, mem] = await Promise.all([api("/visao/ia"), api("/visao/ia/memoria?q=" + encodeURIComponent(E.iaBusca || ""))]);
    E.ia = ia; E.iaMem = mem.itens || [];
    desenharIA();
  } catch (e) { erroNa("msgs", e); }
}

function desenharIA() {
  if (E.modo !== "ia" || !E.ia) return;
  const foco = document.activeElement && document.activeElement.id;
  $("msgs").innerHTML = htmlIA(E.ia, E.iaMem || [], { busca: E.iaBusca || "", editando: E.iaEditando, ensinando: !!E.iaEnsinando });
  if (foco === "ia-busca") { const b = $("ia-busca"); if (b) { b.focus(); b.setSelectionRange(b.value.length, b.value.length); } }
}

async function buscarNaMemoria() {
  try { E.iaMem = (await api("/visao/ia/memoria?q=" + encodeURIComponent(E.iaBusca || ""))).itens || []; desenharIA(); }
  catch (e) { toast(e.message, "erro"); }
}

const idDaMemoria = (id) => (/^\d{1,15}$/.test(String(id)) ? String(id) : "");
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);

/* Pura: a tela inteira, a partir do que o bot mandou. */
function htmlIA(ia, itens, est) {
  const h = ia.hoje || {}, m = ia.memoria || {}, p = ia.prontas || {};
  const total = (h.ia || 0) + (h.prontas || 0) + (h.memoria || 0);
  const tile = (ic, t, v, sub, cor) => '<div class="tile" style="--ac:' + cor + '"><div class="ti">' + ic + " " + esc(t) +
    '</div><div class="tv">' + v + "</div>" + (sub ? '<div class="ts">' + sub + "</div>" : "") + "</div>";

  const estado = '<div class="bloco ia-estado"><div class="bloco-t">⚙️ A IA do privado</div>' +
    '<div class="ia-linha"><span class="ia-sel ' + (ia.ligada ? "on" : "off") + '">' + (ia.ligada ? "🟢 Ligada" : "⚪ Desligada") + "</span>" +
    '<button class="ia-bt" data-ia="' + (ia.ligada ? "desligar" : "ligar") + '">' + (ia.ligada ? "Desligar" : "Ligar") + "</button></div>" +
    (ia.temChave === false ? '<div class="ia-aviso">⚠️ Sem chave da IA: configure no /admin do Discord.</div>' : "") +
    '<div class="ia-linha"><span>Perguntas por pessoa por dia</span><span class="ia-teto">' +
    '<button class="ia-bt" data-ia="teto-menos" title="Menos">−</button><b>' + milhar(ia.porDia) + "</b>" +
    '<button class="ia-bt" data-ia="teto-mais" title="Mais">+</button></span></div>' +
    '<div class="dim">As prontas e as da memória não contam no teto.</div></div>';

  const tiles = '<div class="tiles">' +
    tile("🤔", "IA pensou hoje", milhar(h.ia), milhar(h.perguntas) + " perguntas chegaram", "#5865f2") +
    tile("😉", "Respostas prontas", milhar(h.prontas), "0 token", "#23a55a") +
    tile("🤓", "Da memória", milhar(h.memoria), "0 token", "#f0b232") +
    tile("💸", "Sem gastar a IA", pct((h.prontas || 0) + (h.memoria || 0), total) + "%", "das respostas de hoje", "#eb459e") +
    tile("🔢", "Tokens hoje", milhar(h.tokens), h.cache ? milhar(h.cache) + "% vieram do cache" : "", "#00a8fc") +
    tile("😮‍💨", "Sem fôlego", milhar(h.semFolego), h.falhas ? milhar(h.falhas) + " falhas" : "a IA deu conta", h.semFolego ? "#f23f43" : "#949ba4") +
    "</div>";

  const dias = ia.dias || [];
  const maior = Math.max(1, ...dias.map((d) => (d.ia || 0) + (d.prontas || 0) + (d.memoria || 0)));
  const barras = '<div class="bloco"><div class="bloco-t">📅 14 dias</div><div class="ia-barras">' + dias.map((d) => {
    const alto = (n) => Math.round((100 * (n || 0)) / maior);
    return '<div class="ia-dia" title="' + esc(diaCurto(d.dia)) + " · IA " + (d.ia || 0) + " · prontas " + (d.prontas || 0) + " · memória " + (d.memoria || 0) + '">' +
      '<div class="ia-col"><i class="b-mem" style="height:' + alto(d.memoria) + '%"></i><i class="b-pronta" style="height:' + alto(d.prontas) + '%"></i>' +
      '<i class="b-ia" style="height:' + alto(d.ia) + '%"></i></div><small>' + esc(String(d.dia || "").slice(8, 10)) + "</small></div>";
  }).join("") + '</div><div class="ia-leg"><span><i class="b-ia"></i> IA</span><span><i class="b-pronta"></i> prontas</span><span><i class="b-mem"></i> memória</span></div></div>';

  const prontas = '<div class="bloco"><div class="bloco-t">😉 Respostas prontas (não gastam nada)</div><div class="ia-prontas">' +
    "<span><b>" + milhar(p.linguas) + "</b> línguas de oi, obrigado e tchau</span>" +
    "<span><b>" + milhar(p.perguntas) + "</b> perguntas comuns (pt, en, es)</span>" +
    "<span><b>" + milhar(p.funcoes) + "</b> funções do catálogo</span>" +
    "<span><b>" + milhar(p.eventos) + "</b> eventos do jogo</span></div></div>";

  const cartao = (it) => {
    const id = idDaMemoria(it.id);
    if (!id) return "";
    const editando = String(est.editando || "") === id;
    const etiquetas = [it.doDono ? '<span class="ia-tag dono">🧑 sua</span>' : "", it.ruim ? '<span class="ia-tag ruim">⛔ fora de uso</span>' : "",
      it.antiga ? '<span class="ia-tag antiga">versão antiga</span>' : ""].join("");
    return '<div class="ia-mem' + (it.ruim ? " ruim" : "") + '"><div class="ia-p">' + esc(it.pergunta) + etiquetas + "</div>" +
      (editando
        ? '<textarea class="ia-ed" id="ia-ed-' + id + '" rows="5" maxlength="1800">' + esc(it.resposta) + "</textarea>" +
          '<div class="ia-acoes"><button class="ia-bt pri" data-ia="salvar-edicao" data-mem="' + id + '">Salvar</button>' +
          '<button class="ia-bt" data-ia="cancelar">Cancelar</button></div>'
        : '<div class="ia-r">' + esc(it.resposta) + "</div>" +
          '<div class="ia-meta">usada ' + milhar(it.usos) + "× · 👍 " + milhar(it.boas) + "</div>" +
          '<div class="ia-acoes"><button class="ia-bt" data-ia="editar" data-mem="' + id + '">✏️ Corrigir</button>' +
          (it.ruim ? '<button class="ia-bt" data-ia="liberar" data-mem="' + id + '">↩️ Voltar a usar</button>'
            : '<button class="ia-bt" data-ia="ruim" data-mem="' + id + '">👎 Tirar de uso</button>') +
          '<button class="ia-bt perigo" data-ia="apagar" data-mem="' + id + '">🗑️ Apagar</button></div>') + "</div>";
  };
  const ensinar = est.ensinando
    ? '<div class="ia-mem novo"><div class="ia-p">➕ Ensinar uma resposta</div>' +
      '<input class="ia-in" id="ia-nova-p" maxlength="200" placeholder="A pergunta (ex.: como crio um evento?)">' +
      '<textarea class="ia-ed" id="ia-nova-r" rows="5" maxlength="1800" placeholder="A resposta que a CYRON vai dar"></textarea>' +
      '<div class="ia-acoes"><button class="ia-bt pri" data-ia="salvar-ensino">Ensinar</button><button class="ia-bt" data-ia="cancelar">Cancelar</button></div></div>'
    : "";
  const memoria = '<div class="bloco"><div class="bloco-t">🤓 Memória da IA</div>' +
    '<div class="ia-prontas"><span><b>' + milhar(m.total) + "</b> respostas guardadas</span><span><b>" + milhar(m.usos) +
    "</b> vezes usadas</span><span><b>" + milhar(m.doDono) + "</b> ensinadas por você</span></div>" +
    '<div class="ia-acoes"><button class="ia-bt pri" data-ia="ensinar">➕ Ensinar uma resposta</button>' +
    (m.ruins ? '<button class="ia-bt" data-ia="limpar-ruins">🧹 Apagar as fora de uso (' + milhar(m.ruins) + ")</button>" : "") +
    (m.antigas ? '<button class="ia-bt" data-ia="limpar-antigas">🧹 Apagar as de versão antiga (' + milhar(m.antigas) + ")</button>" : "") + "</div>" +
    ensinar +
    '<input class="ia-in busca" id="ia-busca" maxlength="60" placeholder="🔎 Buscar pergunta…" value="' + esc(est.busca) + '">' +
    (itens.length ? itens.map(cartao).join("") : '<div class="vazio">' + (est.busca ? "Nada com essa busca." : "A memória ainda está vazia: ela enche conforme a IA responde.") + "</div>") +
    '<div class="dim">Sem nome nem ID de quem perguntou. Uma resposta some 90 dias depois do último uso; as que você ensina ou corrige valem mesmo quando o bot muda.</div></div>';

  return '<div class="painel ia">' + estado + tiles + barras + prontas + memoria + "</div>";
}

/* Os botões da tela da IA. */
async function tocarIA(acao, mem) {
  const id = idDaMemoria(mem);
  const mexer = async (corpo, feito) => {
    try { await api("/visao/ia/memoria", { method: "POST", body: JSON.stringify(corpo) }); toast(feito); E.iaEditando = null; E.iaEnsinando = false; await abrirIA(true); }
    catch (e) { toast(e.message, "erro"); }
  };
  const ajustar = async (corpo, feito) => {
    try { E.ia = await api("/visao/ia/ajustes", { method: "POST", body: JSON.stringify(corpo) }); toast(feito); desenharIA(); }
    catch (e) { toast(e.message, "erro"); }
  };
  if (acao === "ligar" || acao === "desligar") {
    const ligar = acao === "ligar";
    if (!ligar && !(await confirmar("Desligar a IA do privado? As respostas prontas e a memória continuam funcionando."))) return;
    return ajustar({ ligada: ligar }, ligar ? "IA ligada." : "IA desligada.");
  }
  if (acao === "teto-menos" || acao === "teto-mais") {
    const n = Math.max(1, Math.min(200, (Number(E.ia && E.ia.porDia) || 10) + (acao === "teto-mais" ? 1 : -1)));
    return ajustar({ por_dia: n }, n + " perguntas por pessoa por dia.");
  }
  if (acao === "editar" && id) { E.iaEditando = id; E.iaEnsinando = false; return desenharIA(); }
  if (acao === "cancelar") { E.iaEditando = null; E.iaEnsinando = false; return desenharIA(); }
  if (acao === "ensinar") { E.iaEnsinando = true; E.iaEditando = null; desenharIA(); const c = $("ia-nova-p"); if (c) c.focus(); return; }
  if (acao === "salvar-edicao" && id) {
    const t = $("ia-ed-" + id); return mexer({ acao: "editar", id: Number(id), resposta: t ? t.value : "" }, "Resposta corrigida.");
  }
  if (acao === "salvar-ensino") {
    const pg = $("ia-nova-p"), rs = $("ia-nova-r");
    return mexer({ acao: "ensinar", pergunta: pg ? pg.value : "", resposta: rs ? rs.value : "" }, "A CYRON aprendeu essa.");
  }
  if (acao === "ruim" && id) return mexer({ acao: "ruim", id: Number(id) }, "Fora de uso: a próxima vez vai para a IA.");
  if (acao === "liberar" && id) return mexer({ acao: "liberar", id: Number(id) }, "De volta em uso.");
  if (acao === "apagar" && id) {
    if (!(await confirmar("Apagar esta resposta da memória?"))) return;
    return mexer({ acao: "apagar", id: Number(id) }, "Apagada.");
  }
  if (acao === "limpar-ruins" || acao === "limpar-antigas") {
    if (!(await confirmar(acao === "limpar-ruins" ? "Apagar todas as respostas fora de uso?" : "Apagar as respostas de versões antigas do bot?"))) return;
    return mexer({ acao }, "Memória limpa.");
  }
}

/* Gráfico de área em SVG, com preenchimento em degradê. Mexível: veja
   ligarGrafico. */
const GW = 600, GH = 150, GP = 10;
const gx = (i, n) => (n <= 1 ? GW / 2 : GP + (i * (GW - 2 * GP)) / (n - 1));
const gy = (v, mn, mx) => GH - GP - ((v - mn) / ((mx - mn) || 1)) * (GH - 2 * GP);
const r1 = (x) => Math.round(x * 10) / 10;

/* A curva passa por todos os pontos e NUNCA vai além deles (Fritsch–Carlson,
   a mesma ideia do curveMonotoneX do d3). A curva de antes (Catmull-Rom)
   "balançava": entre um dia zerado e um pico ela descia ABAIXO do zero e
   furava o chão do gráfico — inventando um número negativo que não existe. */
function caminhoMonotono(p) {
  const n = p.length;
  if (n === 1) return "M" + r1(p[0][0]) + " " + r1(p[0][1]);
  const dx = [], m = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = p[i + 1][0] - p[i][0]; m[i] = (p[i + 1][1] - p[i][1]) / dx[i]; }
  const t = new Array(n);
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], h = a * a + b * b;
    if (h > 9) { const s = 3 / Math.sqrt(h); t[i] = s * a * m[i]; t[i + 1] = s * b * m[i]; }
  }
  let d = "M" + r1(p[0][0]) + " " + r1(p[0][1]);
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += " C" + r1(p[i][0] + h) + " " + r1(p[i][1] + t[i] * h) + " " + r1(p[i + 1][0] - h) + " " +
      r1(p[i + 1][1] - t[i + 1] * h) + " " + r1(p[i + 1][0]) + " " + r1(p[i + 1][1]);
  }
  return d;
}

function svgLinha(id, serie, cor) {
  if (!Array.isArray(serie) || !serie.length) return '<div class="dim">sem dados ainda</div>';
  const mx = Math.max(1, ...serie), mn = Math.min(0, ...serie), n = serie.length;
  const p = serie.map((v, i) => [gx(i, n), gy(v, mn, mx)]);
  const linha = caminhoMonotono(p);
  const area = linha + " L" + r1(p[n - 1][0]) + " " + (GH - GP) + " L" + r1(p[0][0]) + " " + (GH - GP) + " Z";
  return '<svg id="' + id + '" class="area" viewBox="0 0 ' + GW + " " + GH + '" role="img">' +
    '<defs><linearGradient id="' + id + '-g" x1="0" x2="0" y1="0" y2="1">' +
    '<stop offset="0" stop-color="' + cor + '" stop-opacity=".30"/>' +
    '<stop offset="1" stop-color="' + cor + '" stop-opacity="0"/></linearGradient></defs>' +
    '<line x1="' + GP + '" y1="' + (GH - GP) + '" x2="' + (GW - GP) + '" y2="' + (GH - GP) + '" stroke="#3f4147" stroke-width="1" vector-effect="non-scaling-stroke"/>' +
    '<path d="' + area + '" fill="url(#' + id + '-g)"/>' +
    '<path d="' + linha + '" fill="none" stroke="' + cor + '" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>' +
    '<line class="guia" x1="0" y1="' + GP + '" x2="0" y2="' + (GH - GP) + '" stroke="' + cor + '" stroke-width="1" vector-effect="non-scaling-stroke" opacity="0"/>' +
    '<circle class="ponto" r="5" fill="' + cor + '" stroke="#1e1f22" stroke-width="2.5" opacity="0"/></svg>';
}

/* A régua embaixo do gráfico: de quando, até quando, e o pico — sem ela a
   curva mostrava o desenho, mas não a escala. */
function eixo(serie, rotulos) {
  if (!Array.isArray(serie) || !serie.length) return "";
  const mx = Math.max(...serie), i = serie.indexOf(mx);
  return '<div class="eixo"><span>' + esc(diaCurto(rotulos[0])) + "</span>" +
    "<span>pico " + milhar(mx) + (rotulos[i] ? " · " + esc(diaCurto(rotulos[i])) : "") + "</span><span>hoje</span></div>";
}

/* Deixa o gráfico mexível: tocar, arrastar pro lado ou passar o mouse move a
   guia e escreve o valor exato do dia, e quanto mudou do dia anterior. Começa
   mostrando hoje. */
function ligarGrafico(id, serie, rotulos, unidade) {
  const svg = document.getElementById(id); if (!svg || !serie || !serie.length) return;
  const guia = svg.querySelector(".guia"), ponto = svg.querySelector(".ponto");
  const leitura = document.getElementById(id + "-r");
  const n = serie.length, mx = Math.max(1, ...serie), mn = Math.min(0, ...serie);
  const mostrar = (i) => {
    i = Math.max(0, Math.min(n - 1, i));
    const v = serie[i];
    guia.setAttribute("x1", gx(i, n)); guia.setAttribute("x2", gx(i, n)); guia.setAttribute("opacity", ".55");
    ponto.setAttribute("cx", gx(i, n)); ponto.setAttribute("cy", gy(v, mn, mx)); ponto.setAttribute("opacity", "1");
    if (leitura) {
      /* unidade = [singular, plural]: "1 servidor novo", não "1 servidores novos". */
      const u = Array.isArray(unidade) ? unidade[v === 1 ? 0 : 1] : unidade || "";
      leitura.innerHTML = "<b>" + milhar(v) + "</b> " + esc(u) +
        ' <span class="dim">· ' + (i === n - 1 ? "hoje" : esc(diaCurto(rotulos[i], true))) + "</span>" +
        (i > 0 ? " " + diferenca(v, serie[i - 1]) + ' <span class="dim">vs dia anterior</span>' : "");
    }
  };
  /* O dedo cai na régua do SVG, que tem margem: converte pra coordenada do
     desenho antes de achar o dia, senão as pontas erravam o dia. */
  const pos = (ev) => {
    const r = svg.getBoundingClientRect();
    const x = ((ev.clientX - r.left) / r.width) * GW;
    mostrar(Math.round(((x - GP) / (GW - 2 * GP)) * (n - 1)));
  };
  svg.addEventListener("pointerdown", pos);
  svg.addEventListener("pointermove", pos);
  mostrar(n - 1);
}

/* Rosca (donut) em SVG pela técnica de dasharray acumulado. Mostra o total no
   meio e a legenda com os números exatos ao lado. */
function svgDonut(partes) {
  const vis = partes.filter((p) => p.valor > 0), tot = vis.reduce((s, p) => s + p.valor, 0);
  const cx = 70, cy = 70, rho = 48, sw = 20, C = 2 * Math.PI * rho;
  let acc = 0;
  const anel = tot ? vis.map((p) => {
    const len = (p.valor / tot) * C;
    const seg = '<circle cx="' + cx + '" cy="' + cy + '" r="' + rho + '" fill="none" stroke="' + p.cor +
      '" stroke-width="' + sw + '" stroke-dasharray="' + r1(len) + " " + r1(C - len) + '" stroke-dashoffset="' + r1(-acc) +
      '" transform="rotate(-90 ' + cx + " " + cy + ')"/>';
    acc += len; return seg;
  }).join("") : '<circle cx="' + cx + '" cy="' + cy + '" r="' + rho + '" fill="none" stroke="#3f4147" stroke-width="' + sw + '"/>';
  const svg = '<svg class="donut" viewBox="0 0 140 140" width="132" height="132" role="img">' + anel +
    '<text x="70" y="66" text-anchor="middle" class="d-n">' + milhar(tot) + "</text>" +
    '<text x="70" y="84" text-anchor="middle" class="d-l">servidores</text></svg>';
  const leg = '<ul class="legenda">' + partes.map((p) => '<li><span class="lp" style="background:' + p.cor + '"></span>' +
    esc(p.rotulo) + " <b>" + milhar(p.valor) +
    (tot ? ' <span class="dim">' + Math.round((p.valor / tot) * 100) + "%</span>" : "") + "</b></li>").join("") + "</ul>";
  return '<div class="donut-wrap">' + svg + leg + "</div>";
}

/* Ranking em barras: nome inteiro em cima, número à direita, barra embaixo. */
function barrasH(itens, rotulo, valor, sub, cor) {
  const mx = Math.max(1, ...itens.map(valor));
  return '<div class="barras-h"' + (cor ? ' style="--cor-barra:' + cor + '"' : "") + ">" + itens.map((x) =>
    '<div class="bh"><span class="bh-n">' + esc(rotulo(x)) + "</span>" +
    '<span class="bh-v">' + milhar(valor(x)) + (sub && sub(x) ? ' <span class="dim">· ' + esc(sub(x)) + "</span>" : "") + "</span>" +
    '<span class="bh-b"><span style="width:' + Math.max(2, Math.round((valor(x) / mx) * 100)) + '%"></span></span></div>').join("") + "</div>";
}

function desenharPainel() {
  const n = E.painel; if (!n) return;
  const d = n.dinheiro || {}, s = n.servidores || {}, h = n.hoje || {}, cr = n.crescimento || {};
  const dias = n.dias14 || [];
  const vencendo = d.vencendo || [];
  const listinha = (itens, fmt) => itens && itens.length
    ? '<ul class="mini-l">' + itens.map(fmt).join("") + "</ul>" : '<div class="dim">ninguém</div>';

  /* O que PEDE AÇÃO primeiro -- é o que o Discord fazia e faltava aqui. */
  const alertas = (n.atencao && n.atencao.length)
    ? '<div class="alertas"><div class="al-t">🔔 Pede atenção</div>' +
        n.atencao.map((a) => '<div class="al-i">' + esc(a.icone || "") + " " + esc(a.texto) + "</div>").join("") + "</div>"
    : '<div class="alertas ok">✅ Tudo em ordem — nada pedindo atenção.</div>';

  /* Faixa de destaque: traduções dos 14 dias num gráfico MEXÍVEL. Arrasta o dedo
     e a leitura acima mostra o número exato do dia -- "subiu, e subiu TANTO". */
  const hero = '<div class="hero">' +
    '<div class="hero-e"><div class="hero-r">🌐 Traduções hoje</div>' +
      '<div class="hero-v">' + milhar(h.traducoes) + "</div>" +
      '<div class="hero-s">ontem ' + milhar(h.ontem) + " · " + diferenca(h.traducoes, h.ontem) +
        (h.cache ? " · " + milhar(h.cache) + " do cache" : "") + "</div></div>" +
    '<div class="hero-g"><div class="leitura" id="g-trad-r"></div>' + svgLinha("g-trad", n.serie14, "#5865f2") +
      eixo(n.serie14, dias) + "</div></div>";

  /* Quem vence em 7 dias, separado: o cartão "Em teste" contava também quem
     PAGA, e o número embaixo dele não era de teste nenhum. */
  const vencemTeste = vencendo.filter((x) => x.teste).length;
  const vencemPagos = vencendo.length - vencemTeste;
  const tile = (ic, t, v, sub, extra, cor) => '<div class="tile" style="--ac:' + (cor || "var(--azul)") + '"><div class="ti">' + ic + " " + esc(t) + '</div><div class="tv">' + v +
    (extra ? ' <span class="tr-i">' + extra + "</span>" : "") + '</div>' + (sub ? '<div class="ts">' + sub + "</div>" : "") + "</div>";
  const tiles =
    tile("🖥️", "Servidores", milhar(s.ativos), "+" + milhar(s.novos7) + " novos · −" + milhar(s.sairam7) + " saíram (7 dias)", "", "#5865f2") +
    tile("💰", "Pagando", milhar(d.pagando), reais(d.receita) + "/mês" +
      (vencemPagos ? " · " + vencemPagos + " vence" + (vencemPagos > 1 ? "m" : "") + " em 7 dias" : ""), "", "#23a55a") +
    tile("🧪", "Em teste", milhar(d.teste),
      vencemTeste ? vencemTeste + " acaba" + (vencemTeste > 1 ? "m" : "") + " em 7 dias" : "nenhum acabando", "", "#f0b232") +
    tile("🎟️", "Códigos livres", milhar(d.codigosLivres), n.beta?.ligado ? "🧪 beta ligado" : "", "", "#00a8fc") +
    tile("📈", "Traduções · 7 dias", milhar(cr.semana), "7 dias antes: " + milhar(cr.semanaAntes), tendencia(cr.semana, cr.semanaAntes), "#eb459e") +
    tile("🐛", "Erros", milhar(n.erros), n.erros ? "veja embaixo" : "tudo limpo", "", n.erros ? "#f23f43" : "#949ba4");

  /* Rosca da carteira: quem paga, quem testa, quem foi liberado, quem é grátis. */
  const carteira = '<div class="bloco"><div class="bloco-t">🧩 Carteira de servidores</div>' +
    svgDonut([
      { rotulo: "Pagando", valor: d.pagando || 0, cor: "#23a55a" },
      { rotulo: "Em teste", valor: d.teste || 0, cor: "#f0b232" },
      { rotulo: "Liberados", valor: d.liberado || 0, cor: "#00a8fc" },
      { rotulo: "Grátis", valor: d.gratis || 0, cor: "#949ba4" },
    ]) + "</div>";

  const dinheiro = '<div class="bloco"><div class="bloco-t">💰 Dinheiro</div><div class="duas">' +
    '<div><div class="sub-t">⏰ Vencem em 7 dias</div>' +
      listinha(vencendo, (x) => "<li>" + esc(x.nome) + ' <span class="dim">' + dataCurta(x.ate) + (x.teste ? " · teste" : "") + "</span></li>") + "</div>" +
    '<div><div class="sub-t">💸 Não renovaram (30d)</div>' +
      listinha(d.naoRenovaram, (x) => "<li>" + esc(x.nome) + ' <span class="dim">venceu ' + dataCurta(x.venceu) + "</span></li>") + "</div>" +
    "</div></div>";

  const idiomas = (cr.idiomas && cr.idiomas.length)
    ? barrasH(cr.idiomas, (x) => IDIOMA_NOME[x.idioma] || x.idioma, (x) => x.n, null, "#00a8fc")
    : '<span class="dim">ninguém ainda</span>';
  const temEntradas = Array.isArray(cr.entradas14) && cr.entradas14.length;
  const crescimento = '<div class="bloco"><div class="bloco-t">🌱 Servidores novos · 14 dias</div>' +
    (temEntradas
      ? '<div class="leitura" id="g-novos-r"></div>' + svgLinha("g-novos", cr.entradas14, "#23a55a") + eixo(cr.entradas14, dias)
      : '<div class="dim">sem dados ainda</div>') +
    '<div class="sub-t" style="margin-top:14px">🆕 Chegaram nos últimos 7 dias</div>' + listinha(cr.novos, (x) => "<li>" + esc(x) + "</li>") +
    "</div>";

  const linguas = '<div class="bloco"><div class="bloco-t">🌐 Idiomas escolhidos</div>' + idiomas + "</div>";

  const funcoes = '<div class="bloco"><div class="bloco-t">📊 Funções mais usadas · mês</div>' +
    ((n.funcoes && n.funcoes.length)
      ? barrasH(n.funcoes, (x) => x.nome, (x) => x.n, (x) => (x.servidores ? x.servidores + " serv." : ""))
      : '<div class="dim">nada contado este mês ainda</div>') + "</div>";

  const horaErro = (ms) => { if (!ms) return ""; const dt = new Date(ms);
    return dt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) + " " + dt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }); };
  const erros = '<div class="bloco"><div class="bloco-t">🐛 Últimos erros</div>' +
    ((n.errosLista && n.errosLista.length)
      ? n.errosLista.map((e) => '<div class="erro-i"><div class="erro-h">' + esc(e.onde || "erro") + ' <span class="dim">' + horaErro(e.quando) + "</span></div>" +
          '<div class="erro-p">' + esc(e.porque || "") + "</div></div>").join("")
      : '<div class="dim">✅ nenhum erro desde que o bot subiu</div>') + "</div>";

  /* O funil: em que passo cada servidor parou. Instalar não é usar -- doze
     servidores e dois conversando pede saber ONDE os outros dez pararam,
     porque cada passo pede um conserto diferente. */
  const fu = n.funil;
  const funil = fu && Array.isArray(fu.servidores) && fu.servidores.length ? '<div class="bloco"><div class="bloco-t">🧭 Funil · onde cada servidor parou (7 dias)</div>' +
    barrasH(fu.etapas || [], (x) => x.nome, (x) => x.n, null, "#5865f2") +
    '<div class="sub-t" style="margin-top:14px">Servidor por servidor</div>' +
    fu.servidores.map((x) => '<div class="fun-i"><div class="fun-h"><b>' + esc(x.nome) + '</b><span class="fun-e">' + esc((fu.nomes || {})[x.etapa] || x.etapa) + "</span></div>" +
      '<div class="dim">' + milhar(x.membros) + " membros · " + milhar(x.comIdioma) + " com idioma · " +
      (x.mensagens7d == null ? "mensagens: medindo" : milhar(x.mensagens7d) + " mensagens") + " · " +
      milhar(x.falas7d) + " falas nas salas" + (x.pessoas7d ? " (" + milhar(x.pessoas7d) + " pessoas)" : "") + "</div></div>").join("") +
    '<div class="dim" style="margin-top:8px">' + (fu.medindoDesde ? "mensagens contadas desde " + esc(diaCurto(fu.medindoDesde)) : "a contagem de mensagens começou agora; em um dia ela aparece") + "</div></div>" : "";

  const tabela = '<div class="bloco"><div class="bloco-t">🖥️ Servidores · traduções em 7 dias ' +
    '<input id="pf" class="pf" placeholder="buscar…" value="' + esc(E.painelFiltro || "") + '">' +
    '<button class="po" id="po"></button></div>' +
    '<table class="tab"><thead><tr><th>Servidor</th><th class="num">Trad. 7d</th><th>Plano</th></tr></thead>' +
    '<tbody id="pt"></tbody></table></div>';

  const hora = E.painelEm ? new Date(E.painelEm).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "";
  $("msgs").innerHTML = '<div class="painel">' + alertas + hero + '<div class="tiles">' + tiles + "</div>" +
    funil + '<div class="grade">' + carteira + dinheiro + crescimento + linguas + funcoes + erros + "</div>" +
    tabela +
    (hora ? '<div class="atualizado">atualizado às ' + hora + " · ⟳ para recarregar</div>" : "") + "</div>";
  ligarGrafico("g-trad", n.serie14, dias, ["tradução", "traduções"]);
  if (temEntradas) ligarGrafico("g-novos", cr.entradas14, dias, ["servidor novo", "servidores novos"]);
  desenharTabelaDoPainel();
  /* Buscar e ordenar mexem SÓ na tabela. Antes cada letra redesenhava o painel
     inteiro: os gráficos voltavam pro "hoje" e o teclado do celular piscava. */
  $("pf").oninput = () => { E.painelFiltro = $("pf").value; desenharTabelaDoPainel(); };
  $("po").onclick = () => { E.painelOrdem = E.painelOrdem === "nome" ? "traducoes" : "nome"; desenharTabelaDoPainel(); };
}

function desenharTabelaDoPainel() {
  const n = E.painel, corpo = $("pt"); if (!n || !corpo) return;
  const selo = { pago: "🟢", liberado: "🔵", teste: "🟡", gratis: "⚪" };
  const filtro = (E.painelFiltro || "").toLowerCase();
  let linhas = (n.top || []).filter((x) => String(x.nome || "").toLowerCase().includes(filtro));
  if (E.painelOrdem === "nome") linhas = linhas.slice().sort((a, b) => String(a.nome).localeCompare(String(b.nome)));
  corpo.innerHTML = linhas.map((x) =>
    "<tr><td>" + (selo[x.situacao] || "⚪") + " " + esc(x.nome) + '</td><td class="num">' + milhar(x.traducoes) + "</td><td>" + esc(x.plano) + "</td></tr>").join("") ||
    '<tr><td colspan="3" class="vazio">nenhum</td></tr>';
  $("po").textContent = E.painelOrdem === "nome" ? "A→Z" : "mais usados";
}

async function abrirCanal(c) {
  if (c === "__stats__") return abrirStatsDoServidor();
  E.c = c; E.canal = E.canais.find((x) => x.id === c) || null; E.msgs = []; pararPoll();
  desenharMeio();
  const dm = !!(E.canal && E.canal.tipo === "privado");
  $("nome-c").textContent = E.canal ? (dm ? "@ " : E.canal.tipo === "avisos" ? "📢 " : "# ") + E.canal.nome : "";
  $("bt-perfil").hidden = !(dm && /^\d{15,25}$/.test(String(E.canal.usuario || "")));
  $("msgs").innerHTML = '<div class="vazio">Carregando…</div>';
  $("escrever").hidden = false;
  const pode = !E.canal || E.canal.escrever;
  $("texto").disabled = !pode; $("bt-enviar").disabled = !pode; $("bt-emo").disabled = !pode;
  if (!pode) $("painel-emo").hidden = true;
  $("texto").placeholder = !pode ? "A CYRON não pode falar neste canal"
    : dm ? "Responder " + E.canal.nome + " como CYRON"
    : "Conversar em #" + (E.canal ? E.canal.nome : "") + " como CYRON";
  $("nota").textContent = "";
  mostrarColuna("m");
  try {
    const j = await api("/visao/mensagens?c=" + encodeURIComponent(c));
    if (E.c !== c) return;
    E.msgs = j.mensagens; desenharMensagens();
    avisarCanalAoVivo();
    comecarPoll();
  } catch (e) { erroNa("msgs", e); }
}

/* ---------------- Visão geral de um servidor (Fase 1 do app) ----------------
   Uma "aba" fixa no topo da lista de canais (data-c="__stats__"). Abre no lugar
   das mensagens e mostra os mesmos números do painel do site, mas só deste
   servidor: traduções, idiomas, cache, cotas do mês e estado das funções. */
async function abrirStatsDoServidor() {
  E.c = "__stats__"; E.canal = null; E.msgs = []; pararPoll(); avisarCanalAoVivo();
  if (E.modo === "servidor") desenharCanais();
  const s = E.servidores.find((x) => x.id === E.g);
  $("nome-c").textContent = "📊 Visão geral" + (s ? " · " + s.nome : "");
  $("bt-perfil").hidden = true;
  $("aovivo").hidden = true;
  $("escrever").hidden = true;
  $("msgs").innerHTML = '<div class="vazio">Carregando os números…</div>';
  mostrarColuna("m");
  try {
    const [st, dg] = await Promise.all([
      api("/visao/servidor?g=" + encodeURIComponent(E.g)),
      api("/visao/diagnostico?g=" + encodeURIComponent(E.g)).catch(() => null),
    ]);
    if (E.c !== "__stats__") return;
    E.stats = st; E.diag = dg;
    desenharStatsServidor(st);
    $("rolo-m").scrollTop = 0;
  } catch (e) { erroNa("msgs", e); }
}

/* Depois de uma ação (ligar função, consertar): rebusca os números e o
   diagnóstico e redesenha, para a tela refletir o que mudou. */
async function recarregarPainel() {
  const [st, dg] = await Promise.all([
    api("/visao/servidor?g=" + encodeURIComponent(E.g)).catch(() => E.stats),
    api("/visao/diagnostico?g=" + encodeURIComponent(E.g)).catch(() => E.diag),
  ]);
  if (E.c !== "__stats__") return;
  E.stats = st || E.stats; E.diag = dg || E.diag;
  desenharStatsServidor(E.stats);
}

function tileStat(ic, t, v, sub, cor) {
  return '<div class="tile" style="--ac:' + cor + '"><div class="ti">' + ic + " " + esc(t) + "</div>" +
    '<div class="tv">' + esc(v) + "</div>" + (sub ? '<div class="ts">' + esc(sub) + "</div>" : "") + "</div>";
}

function desenharStatsServidor(st) {
  const soma7 = (st.dias7 || []).reduce((a, d) => a + (Number(d.t) || 0), 0);
  const m = st.mes || {};
  const totalMes = (Number(m.traducoes) || 0) + (Number(m.cache) || 0);
  const pctCache = totalMes ? Math.round(((Number(m.cache) || 0) / totalMes) * 100) : 0;
  const tiles = '<div class="tiles">' +
    tileStat("🌐", "Traduções", milhar(st.traducoes), "desde que a CYRON chegou", "#5865f2") +
    tileStat("📈", "Últimos 7 dias", milhar(soma7), "traduções na semana", "#eb459e") +
    tileStat("🗣️", "Idiomas", milhar(st.idiomas), milhar(st.salas) + " sala" + (st.salas === 1 ? "" : "s"), "#23a55a") +
    tileStat("💾", "Do cache", milhar(st.cache), "traduções que não gastaram cota", "#00a8fc") +
    "</div>";
  const cotas = '<div class="bloco"><div class="bloco-t">📅 Cotas deste mês</div><div class="tiles">' +
    tileStat("🌐", "Traduções no mês", milhar(m.traducoes), "", "#5865f2") +
    tileStat("🔑", "Caracteres Azure", milhar(m.azure), "a chave com cota", "#f0b232") +
    tileStat("💾", "Veio do cache", pctCache + "%", "de graça", "#23a55a") +
    '</div><div class="dim" style="margin-top:10px">Só a chave Azure do dono tem cota mensal. Bandeira, botão, motor grátis e cache não entram nessa conta. O limite depende do plano Azure.</div></div>';
  const func = st.funcoes || {};
  const linha = (fn, lig) => '<div class="fx"><span class="fx-i">' + ICONE_FUNCAO[fn] + "</span>" +
    '<span class="fx-t">' + esc(NOME_FUNCAO[fn]) + '</span>' +
    '<button class="sw' + (lig ? " on" : "") + '" data-fn="' + fn + '" role="switch" aria-checked="' + (lig ? "true" : "false") +
    '" aria-label="' + esc(NOME_FUNCAO[fn]) + '"><span class="dot"></span></button></div>';
  const funcoes = '<div class="bloco"><div class="bloco-t">⚙️ Funções deste servidor</div>' +
    linha("bandeira", func.bandeira !== false) +
    linha("niveis", !!func.niveis) +
    linha("boas_vindas", !!func.boas_vindas) +
    '<div class="dim" style="margin-top:8px">Toque para ligar ou desligar. As boas-vindas se ligam escolhendo o canal no Discord.</div></div>';
  $("msgs").innerHTML = '<div class="stats-srv">' + desenharDiagnostico(E.diag) + tiles + graficoBarras(st.dias7) + cotas + funcoes + "</div>";
}

/* O diagnóstico da CYRON: cada achado vira um cartão; o que tem ação ganha um
   botão (confirma → chama o bot → recarrega). "Está tudo em ordem" não aparece
   como cartão -- só some a seção quando não há nada a mostrar. */
const ACOES_DIAG = {
  refazer_webhooks: { botao: "Refazer agora", pergunta: "Refazer os webhooks das salas que estão sem?", caminho: "/visao/consertar", corpo: { o: "webhooks" }, feito: "Webhooks refeitos." },
  ligar_niveis: { botao: "Ligar", pergunta: "Ligar os níveis e XP neste servidor?", caminho: "/visao/funcao", corpo: { funcao: "niveis", ligado: true }, feito: "Níveis ligados." },
  ligar_bandeira: { botao: "Ligar", pergunta: "Ligar a tradução por bandeira neste servidor?", caminho: "/visao/funcao", corpo: { funcao: "bandeira", ligado: true }, feito: "Bandeira ligada." },
};
function desenharDiagnostico(dg) {
  const achados = (dg && dg.achados) || [];
  const mostrar = achados.filter((a) => a.nivel !== "ok");
  const emoji = { erro: "🔴", aviso: "⚠️", info: "💡" };
  /* O semáforo: travada (algum erro), precisa de atenção (algum aviso) ou funcionando. */
  const sinal = mostrar.some((a) => a.nivel === "erro") ? ["erro", "🔴", "Travada"]
    : mostrar.some((a) => a.nivel === "aviso") ? ["aviso", "🟠", "Precisa de atenção"] : ["ok", "🟢", "Funcionando"];
  const semaforo = '<div class="semaforo ' + sinal[0] + '">' + sinal[1] + " " + sinal[2] + "</div>";
  if (!mostrar.length) {
    return '<div class="bloco"><div class="bloco-t">🩺 Diagnóstico da CYRON</div>' + semaforo +
      '<div class="dg ok"><div class="dg-i">✅</div><div class="dg-c"><div class="dg-t">Está tudo em ordem</div>' +
      '<div class="dg-x">Não achei nada para consertar neste servidor.</div></div></div></div>';
  }
  const linhas = mostrar.map((a) => {
    const btn = a.acao && ACOES_DIAG[a.acao]
      ? '<button class="dg-bt" data-acao="' + esc(a.acao) + '">' + esc(ACOES_DIAG[a.acao].botao) + "</button>"
      : "";
    return '<div class="dg ' + (emoji[a.nivel] ? a.nivel : "info") + '"><div class="dg-i">' + (emoji[a.nivel] || "💡") + "</div>" +
      '<div class="dg-c"><div class="dg-t">' + esc(a.titulo) + '</div><div class="dg-x">' + esc(a.texto) + "</div>" + btn + "</div></div>";
  }).join("");
  return '<div class="bloco"><div class="bloco-t">🩺 Diagnóstico da CYRON</div>' + semaforo + linhas + "</div>";
}

/* O toque num botão de ação do diagnóstico: confirma, chama o bot (whitelist
   em ACOES_DIAG, nunca texto livre) e recarrega o painel. */
async function tocarAcao(acao) {
  if (E.c !== "__stats__") return;
  const info = ACOES_DIAG[acao];
  if (!info) return;
  const ok = await confirmar(info.pergunta);
  if (!ok) return;
  try {
    await api(info.caminho, { method: "POST", body: JSON.stringify(Object.assign({ g: E.g }, info.corpo)) });
    if (E.c !== "__stats__") return;
    await recarregarPainel();
    toast(info.feito, "ok");
  } catch (e) {
    if (e.message !== "login" && e.message !== "dono") toast(e.message, "erro");
  }
}

function graficoBarras(dias7) {
  if (!dias7 || !dias7.length) return "";
  const topo = Math.max(1, ...dias7.map((d) => Number(d.t) || 0));
  const nomes = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  const cols = dias7.map((d) => {
    const dia = new Date(String(d.d) + "T00:00:00Z").getUTCDay();
    const v = Number(d.t) || 0;
    const alt = Math.max(4, Math.round((v / topo) * 100));
    return '<div class="bcol" title="' + milhar(v) + ' traduções"><span class="bval">' + (v ? emK(v) : "") + "</span>" +
      '<div class="bhaste" style="height:' + alt + '%"></div><small>' + nomes[dia] + "</small></div>";
  }).join("");
  return '<div class="bloco"><div class="bloco-t">🌐 Traduções por dia · última semana</div><div class="bbarras">' + cols + "</div></div>";
}

/* ---- ligar/desligar funções (Fase 2) ---- */
const NOME_FUNCAO = { bandeira: "Traduzir ao reagir com bandeira", niveis: "Níveis e XP", boas_vindas: "Boas-vindas a quem entra" };
const ICONE_FUNCAO = { bandeira: "🚩", niveis: "⬆️", boas_vindas: "👋" };

function estaLigada(func, fn) {
  if (fn === "bandeira") return (func || {}).bandeira !== false;
  return !!(func || {})[fn];
}

/* O toque num interruptor: confirma e chama o bot. Boas-vindas só desliga pelo
   app (ligar precisa escolher o canal no Discord) -- aí nem pergunto, só aviso. */
async function tocarFuncao(fn) {
  if (!E.stats || E.c !== "__stats__" || !NOME_FUNCAO[fn]) return;
  const ligada = estaLigada(E.stats.funcoes, fn);
  const alvo = !ligada;
  if (fn === "boas_vindas" && alvo) {
    toast("Para ligar as boas-vindas, escolha o canal no Discord (/boas-vindas).");
    return;
  }
  const ok = await confirmar((alvo ? "Ligar" : "Desligar") + " “" + NOME_FUNCAO[fn] + "” neste servidor?");
  if (!ok) return;
  try {
    const r = await api("/visao/funcao", { method: "POST", body: JSON.stringify({ g: E.g, funcao: fn, ligado: alvo }) });
    if (E.c !== "__stats__") return;
    if (r && r.funcoes) E.stats.funcoes = r.funcoes;
    desenharStatsServidor(E.stats);
    toast((alvo ? "Ligado: " : "Desligado: ") + NOME_FUNCAO[fn], "ok");
    recarregarPainel();
  } catch (e) {
    if (e.message !== "login" && e.message !== "dono") toast(e.message, "erro");
  }
}

/* Uma pergunta Sim/Cancelar no meio da tela. Devolve uma Promise que resolve
   true (confirmou) ou false. Fecha com Esc ou tocando fora. */
function confirmar(texto) {
  const cx = $("confirma"), sim = $("confirma-sim"), nao = $("confirma-nao");
  $("confirma-txt").textContent = texto;
  cx.hidden = false;
  return new Promise((resolve) => {
    const fechar = (v) => {
      cx.hidden = true;
      sim.onclick = nao.onclick = cx.onclick = null;
      document.removeEventListener("keydown", aoTeclar);
      resolve(v);
    };
    const aoTeclar = (ev) => { if (ev.key === "Escape") fechar(false); };
    sim.onclick = () => fechar(true);
    nao.onclick = () => fechar(false);
    cx.onclick = (ev) => { if (ev.target === cx) fechar(false); };
    document.addEventListener("keydown", aoTeclar);
    sim.focus();
  });
}

let toastTimer = null;
function toast(msg, tipo) {
  const t = $("toast");
  t.className = "toast" + (tipo ? " " + tipo : "");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3400);
}

async function carregarAnteriores() {
  if (!E.msgs.length || E.carregando) return;
  E.carregando = true;
  try {
    const j = await api("/visao/mensagens?c=" + encodeURIComponent(E.c) + "&antes=" + encodeURIComponent(E.msgs[0].id));
    const ids = new Set(E.msgs.map((m) => m.id));
    E.msgs = j.mensagens.filter((m) => !ids.has(m.id)).concat(E.msgs);
    desenharMensagens("topo");
  } catch (e) { $("nota").textContent = e.message; }
  E.carregando = false;
}

async function novidades() {
  if (!E.c || document.hidden || E.carregando) return;
  const c = E.c, ultimo = E.msgs.length ? E.msgs[E.msgs.length - 1].id : "";
  try {
    const j = await api("/visao/mensagens?c=" + encodeURIComponent(c) + (ultimo ? "&depois=" + encodeURIComponent(ultimo) : ""));
    if (E.c !== c || !j.mensagens.length) return;
    const ids = new Set(E.msgs.map((m) => m.id));
    const novas = j.mensagens.filter((m) => !ids.has(m.id));
    if (novas.length) { E.msgs = E.msgs.concat(novas); desenharMensagens("parado"); }
  } catch (e) { /* a próxima volta tenta de novo */ }
}
function comecarPoll() { pararPoll(); if (!V.pronto) E.timer = setInterval(novidades, POLL_MS); }
function pararPoll() { if (E.timer) clearInterval(E.timer); E.timer = null; }

/* ---------------- ao vivo (WebSocket com o bot, não com o Discord) ---------------- */

function conectarAoVivo() {
  if (!token || V.desistiu || (V.ws && V.ws.readyState <= 1)) return;
  let ws;
  try { ws = new WebSocket(AO_VIVO); } catch (e) { return; }
  V.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ tipo: "entrar", token }));
  ws.onmessage = (ev) => {
    let e; try { e = JSON.parse(ev.data); } catch (x) { return; }
    if (e.tipo === "pronto") {
      V.pronto = true; V.espera = 2000;
      $("aovivo").hidden = false;
      if (E.c) { ws.send(JSON.stringify({ tipo: "canal", c: E.c })); novidades(); }
      pararPoll();
    } else if (e.tipo === "mensagem" && e.mensagem && E.c) {
      if (!E.msgs.some((m) => m.id === e.mensagem.id)) { E.msgs.push(e.mensagem); desenharMensagens("parado"); }
    } else if (e.tipo === "editada" && e.mensagem) {
      const i = E.msgs.findIndex((m) => m.id === e.mensagem.id);
      if (i >= 0) { E.msgs[i] = e.mensagem; desenharMensagens("parado"); }
    } else if (e.tipo === "apagada") {
      const antes = E.msgs.length;
      E.msgs = E.msgs.filter((m) => m.id !== e.id);
      if (E.msgs.length !== antes) desenharMensagens("parado");
    }
  };
  ws.onclose = (ev) => {
    V.ws = null; V.pronto = false;
    $("aovivo").hidden = true;
    if (E.c) comecarPoll();
    /* 4003: o bot disse que esta conta não é dona. Insistir não muda isso. */
    if (ev.code === 4003) { V.desistiu = true; return; }
    setTimeout(conectarAoVivo, V.espera);
    V.espera = Math.min(V.espera * 2, 30000);
  };
}
function avisarCanalAoVivo() {
  if (V.ws && V.pronto) V.ws.send(JSON.stringify({ tipo: "canal", c: E.c || "" }));
}

/* ---------------- 🔐 enviar como CYRON: confirmar + o código ----------------

   Dono, 06/12: confirmar antes de falar como a CYRON, e "ter um código para
   enviar". A janela diz ONDE a mensagem vai cair e mostra o texto; o código é
   conferido pelo bot (o app só repassa), e depois de acertar fica liberado por
   10 minutos naquele login. Bot sem o código (versão antiga): só a confirmação. */
const COD = { estado: null };

async function estadoDoCodigo() {
  try { COD.estado = await api("/visao/codigo"); }
  catch (e) { if (e.message === "login") throw e; COD.estado = { ligado: false }; }
  return COD.estado;
}

function ondeVaiCair() {
  const c = E.canal;
  if (!c) return "Enviar como CYRON?";
  if (c.tipo === "privado") return "Responder @" + c.nome + " como CYRON?";
  const s = E.servidores.find((x) => x.id === E.g);
  return "Enviar como CYRON em #" + c.nome + (s ? " · " + s.nome : "") + "?";
}

function textoDaTrava(ate) {
  const d = new Date(Number(ate) || Date.now());
  return "🔒 O envio travou por erros no código até " + String(d.getHours()).padStart(2, "0") + ":" +
    String(d.getMinutes()).padStart(2, "0") + ".";
}

/* A janela. modo: "criar" | "digitar" | "liberado" | "travado". Resolve
   { criar }, { codigo }, {} (liberado) ou null (cancelou). Tudo por
   textContent: o nome do canal e o texto podem ter vindo de estranhos. */
function abrirEnvio(texto, modo, aviso) {
  const cx = $("envio"), sim = $("envio-sim"), nao = $("envio-nao"), c1 = $("envio-cod"), c2 = $("envio-cod2");
  $("envio-onde").textContent = ondeVaiCair();
  $("envio-previa").textContent = texto.length > 280 ? texto.slice(0, 279) + "…" : texto;
  c1.value = ""; c2.value = "";
  $("envio-campos").hidden = modo === "liberado" || modo === "travado";
  c2.hidden = modo !== "criar";
  $("envio-rot").textContent = modo === "criar"
    ? "Crie o seu código de envio (4 a 8 números). Ele vai ser pedido para falar como a CYRON."
    : "Seu código de envio";
  $("envio-erro").textContent = aviso || "";
  const ate = COD.estado && Number(COD.estado.liberado_ate);
  $("envio-dica").textContent = modo === "liberado" && ate > Date.now()
    ? "🔓 Liberado por mais " + Math.max(1, Math.round((ate - Date.now()) / 60000)) + " min" : "";
  sim.textContent = modo === "criar" ? "Criar e enviar" : "Enviar";
  sim.disabled = modo === "travado";
  cx.hidden = false;
  return new Promise((resolve) => {
    const fechar = (v) => {
      cx.hidden = true; c1.value = ""; c2.value = "";
      sim.onclick = nao.onclick = cx.onclick = null;
      document.removeEventListener("keydown", tecla);
      resolve(v);
    };
    const tecla = (ev) => {
      if (ev.key === "Escape") fechar(null);
      else if (ev.key === "Enter" && ev.target && ev.target.tagName === "INPUT") { ev.preventDefault(); sim.click(); }
    };
    sim.onclick = () => {
      if (modo === "liberado") return fechar({});
      const a = c1.value.trim();
      if (!/^\d{4,8}$/.test(a)) { $("envio-erro").textContent = "O código tem de 4 a 8 números."; return; }
      if (modo === "criar" && c2.value.trim() !== a) { $("envio-erro").textContent = "Os dois códigos não são iguais."; return; }
      fechar(modo === "criar" ? { criar: a } : { codigo: a });
    };
    nao.onclick = () => fechar(null);
    cx.onclick = (ev) => { if (ev.target === cx) fechar(null); };
    document.addEventListener("keydown", tecla);
    (modo === "criar" || modo === "digitar" ? c1 : sim).focus();
  });
}

function modoDoCodigo(est) {
  const agora = Date.now();
  if (!est || !est.ligado) return "liberado";
  if (Number(est.travado_ate) > agora) return "travado";
  if (!est.criado) return "criar";
  return Number(est.liberado_ate) > agora ? "liberado" : "digitar";
}

async function enviar() {
  const caixa = $("texto"), texto = caixa.value.trim();
  if (!texto || !E.c) return;
  $("bt-enviar").disabled = true;
  try {
    const est = await estadoDoCodigo();
    let modo = modoDoCodigo(est);
    let aviso = modo === "travado" ? textoDaTrava(est.travado_ate) : "";
    for (let volta = 0; volta < 8; volta++) {
      const r = await abrirEnvio(texto, modo, aviso);
      if (!r) break; // cancelou: o texto continua na caixa
      try {
        if (r.criar) COD.estado = await api("/visao/codigo", { method: "POST", body: JSON.stringify({ acao: "criar", novo: r.criar }) });
        $("nota").textContent = "Enviando…";
        const j = await api("/visao/enviar", { method: "POST",
          body: JSON.stringify(Object.assign({ c: E.c, texto }, r.codigo ? { codigo: r.codigo } : {})) });
        if (COD.estado) COD.estado.liberado_ate = j.liberado_ate || 0;
        caixa.value = ""; ajustarCaixa(); mostrarPrevia();
        if (!E.msgs.some((m) => m.id === j.mensagem.id)) E.msgs.push(j.mensagem);
        desenharMensagens();
        $("nota").textContent = "";
        break;
      } catch (e) {
        $("nota").textContent = "";
        const k = e.dados && e.dados.codigo;
        if (k === "errado") { modo = "digitar"; aviso = "Código errado. " + (Number(e.dados.restam) || 0) + " tentativa(s) antes de travar."; continue; }
        if (k === "pedir") { modo = "digitar"; aviso = ""; continue; }
        if (k === "criar") { modo = "criar"; aviso = ""; continue; }
        if (k === "existe") { modo = "digitar"; aviso = "Já existe um código. Digite o seu."; continue; }
        if (k === "travado") { modo = "travado"; aviso = textoDaTrava(e.dados.travado_ate); continue; }
        if (e.message !== "login") $("nota").textContent = "Não foi: " + e.message;
        break;
      }
    }
  } catch (e) { if (e.message !== "login") $("nota").textContent = "Não foi: " + e.message; }
  $("bt-enviar").disabled = false;
  caixa.focus();
}
function ajustarCaixa() { const t = $("texto"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 180) + "px"; }

/* ---------------- os emojis da CYRON ----------------

   O app fala COMO a CYRON, e os emojis do aplicativo (os da ficha de herói,
   as carinhas dela, as figurinhas) só ela pode usar -- inclusive os
   animados, sem Nitro. O botão 😊 abre todos; tocar põe o atalho :nome: na
   caixa, e o bot troca pelo emoji na hora de enviar. A prévia mostra como
   vai ficar. */
const EMO = { lista: null, grupo: "kingshot" };
const NOMES_DOS_GRUPOS = { kingshot: "Kingshot", cyron: "CYRON", figurinhas: "Figurinhas" };

async function carregarEmojis() {
  if (EMO.lista) return EMO.lista;
  const j = await api("/visao/emojis");
  /* Só o que tem cara de emoji: o nome e o id entram numa página. */
  EMO.lista = (j.emojis || []).filter((e) => /^\d{15,25}$/.test(String(e.id)) && /^\w{2,32}$/.test(String(e.atalho)) &&
    /^\w{2,32}$/.test(String(e.nome)));
  return EMO.lista;
}

function urlDoEmoji(e) {
  return "https://cdn.discordapp.com/emojis/" + e.id + "." + (e.animado ? "gif" : "png") + "?size=48";
}

function desenharEmojis() {
  const grupos = [...new Set(EMO.lista.map((e) => e.grupo))];
  if (!grupos.length) { $("abas-emo").innerHTML = ""; $("grade-emo").textContent = "A CYRON ainda não tem emojis."; return; }
  if (!grupos.includes(EMO.grupo)) EMO.grupo = grupos[0];
  $("abas-emo").innerHTML = grupos.map((g) => '<button data-grupo="' + esc(g) + '"' + (g === EMO.grupo ? ' class="sel"' : "") + ">" +
    esc(NOMES_DOS_GRUPOS[g] || g) + "</button>").join("");
  $("grade-emo").innerHTML = EMO.lista.filter((e) => e.grupo === EMO.grupo).map((e) =>
    '<button data-atalho="' + esc(e.atalho) + '" title=":' + esc(e.atalho) + ':"><img alt=":' + esc(e.atalho) + ':" src="' +
    esc(urlDoEmoji(e)) + '" loading="lazy"></button>').join("");
}

async function abrirEmojis() {
  const p = $("painel-emo");
  if (!p.hidden) { p.hidden = true; return; }
  p.hidden = false;
  if (!EMO.lista) $("grade-emo").textContent = "Carregando…";
  try { await carregarEmojis(); desenharEmojis(); }
  catch (e) { $("grade-emo").textContent = "Não consegui carregar os emojis: " + e.message; }
}

function porNaCaixa(atalho) {
  const t = $("texto");
  const junto = ":" + atalho + ": ";
  const a = t.selectionStart == null ? t.value.length : t.selectionStart;
  const b = t.selectionEnd == null ? a : t.selectionEnd;
  t.value = (t.value.slice(0, a) + junto + t.value.slice(b)).slice(0, 2000);
  t.selectionStart = t.selectionEnd = Math.min(a + junto.length, t.value.length);
  ajustarCaixa(); mostrarPrevia();
  /* No celular, focar abriria o teclado por cima do painel. */
  if (matchMedia("(pointer: fine)").matches) t.focus();
}

/* O mesmo que o bot faz ao enviar: :atalho: vira o emoji; o que já é emoji
   fica. */
function trocarAtalhos(texto) {
  const mapa = new Map();
  for (const e of EMO.lista || []) { mapa.set(e.atalho, e); mapa.set(e.nome, e); }
  return String(texto).replace(/<a?:\w+:\d+>|:(\w{2,32}):/g, (tudo, atalho) => {
    const e = atalho && mapa.get(atalho);
    return e ? "<" + (e.animado ? "a" : "") + ":" + e.nome + ":" + e.id + ">" : tudo;
  });
}

function mostrarPrevia() {
  const p = $("previa-emo"), texto = $("texto").value;
  const trocado = EMO.lista ? trocarAtalhos(texto) : texto;
  if (trocado === texto) { p.hidden = true; p.innerHTML = ""; return; }
  p.hidden = false;
  p.innerHTML = "<small>Prévia:</small>" + fmt(trocado);
}

/* ---------------- começo ---------------- */

$("bt-entrar").onclick = entrar;
$("bt-sair").onclick = sair;
$("bt-recarregar").onclick = () => E.modo === "painel" ? abrirPainel(true) : E.modo === "ia" ? abrirIA(true) : (E.c && abrirCanal(E.c));
$("bt-enviar").onclick = enviar;
$("texto").addEventListener("input", () => { ajustarCaixa(); mostrarPrevia(); });
$("bt-emo").onclick = abrirEmojis;
$("abas-emo").addEventListener("click", (ev) => { const b = ev.target.closest("[data-grupo]"); if (b) { EMO.grupo = b.dataset.grupo; desenharEmojis(); } });
$("grade-emo").addEventListener("click", (ev) => { const b = ev.target.closest("[data-atalho]"); if (b) porNaCaixa(b.dataset.atalho); });
$("texto").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && !ev.shiftKey && matchMedia("(pointer: fine)").matches) { ev.preventDefault(); enviar(); }
});
$("lista-s").addEventListener("click", (ev) => { const el = ev.target.closest("[data-g]"); if (el) abrirServidor(el.dataset.g); });
$("lista-c").addEventListener("click", (ev) => { const el = ev.target.closest("[data-c]"); if (el) abrirCanal(el.dataset.c); });
$("msgs").addEventListener("click", (ev) => {
  const ia = ev.target.closest("[data-ia]"); if (ia) return tocarIA(ia.dataset.ia, ia.dataset.mem);
  const pu = ev.target.closest("[data-u]"); if (pu) return abrirPerfil(pu.dataset.u);
  const sw = ev.target.closest("[data-fn]"); if (sw) return tocarFuncao(sw.dataset.fn);
  const ac = ev.target.closest("[data-acao]"); if (ac) return tocarAcao(ac.dataset.acao);
  const b = ev.target.closest("[data-ler]"); if (b) lerCalendario(b.dataset.ler);
});
/* A busca na memória da IA: espera a pessoa parar de digitar. */
$("msgs").addEventListener("input", (ev) => {
  if (ev.target.id !== "ia-busca") return;
  clearTimeout(E.iaBuscaTimer);
  E.iaBuscaTimer = setTimeout(() => { E.iaBusca = ev.target.value.slice(0, 60); buscarNaMemoria(); }, 450);
});
document.querySelectorAll(".voltar").forEach((b) => b.addEventListener("click", () => {
  pararPoll(); E.c = ""; avisarCanalAoVivo();
  mostrarColuna(b.dataset.ir === "s" ? "s" : "c");
}));
document.addEventListener("visibilitychange", () => { if (!document.hidden) { novidades(); conectarAoVivo(); } });

async function trocarCodePorToken(code) {
  try {
    const r = await fetch(FUNCAO, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, redirect_uri: VOLTA, visao: true }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.token) throw new Error(j.erro || "login expirou, tente de novo");
    token = j.token; guardar("cyron-visao-token", token);
    history.replaceState(null, "", VOLTA);
    $("entrar").hidden = true;
    await iniciar();
  } catch (e) { history.replaceState(null, "", VOLTA); telaEntrar(e.message); }
}

async function iniciar() {
  if (!token) return telaEntrar();
  try {
    const eu = await api("/visao/eu");
    $("eu-nome").textContent = eu.bot.nome;
    if (eu.bot.avatar) $("eu-av").src = eu.bot.avatar;
    armarVoltar();
    conectarAoVivo();
    const j = await api("/visao/servidores");
    E.servidores = j.servidores;
    desenharServidores();
    /* No PC as três colunas aparecem juntas: abre o primeiro servidor para a
       tela não começar vazia. */
    if (matchMedia("(min-width: 821px)").matches && E.servidores[0]) abrirServidor(E.servidores[0].id, true);
  } catch (e) {
    if (e.message !== "login" && e.message !== "dono") {
      $("lista-s").innerHTML = '<div class="erro">Não consegui falar com a CYRON: ' + esc(e.message) + ". Ela pode estar reiniciando; tente de novo em um minuto.</div>";
    }
  }
}

(function () {
  const q = new URLSearchParams(location.search);
  const code = q.get("code"), estado = q.get("state");
  if (q.get("error")) { history.replaceState(null, "", VOLTA); return telaEntrar(); }
  if (code) {
    const guardado = ler("cyron-estado"); guardar("cyron-estado", null);
    /* So' recusa se havia um estado guardado e ele NAO bate (ataque de CSRF).
       Se nao havia nenhum -- armazenamento perdido entre contextos no celular --,
       segue: quem conclui o login ganha um token da PROPRIA conta, e o bot so'
       deixa ver/falar se essa conta for a dona (/visao/eu devolve 403 se nao
       for). Era este `!estado` exigindo o estado guardado que travava o celular
       num loop de "entrar de novo". */
    if (guardado && estado !== guardado) { history.replaceState(null, "", VOLTA); return telaEntrar(); }
    history.replaceState(null, "", VOLTA);
    return trocarCodePorToken(code);
  }
  if (token) iniciar(); else telaEntrar();
})();

/* ---------------- 👤 o perfil de uma pessoa ----------------
   Toque no nome, na foto ou na @ de alguém (ou no 👤 do privado): a conta, os
   servidores em comum com a CYRON e o que a pessoa tem na CYRON. Tudo o que
   vem do Discord passa pelo esc: nome de pessoa é texto de estranho. */
const dataBR = (ms) => (ms ? new Date(ms).toLocaleDateString("pt-BR") : "—");

function htmlPerfil(p) {
  /* O fundo é uma imagem (src só https), e a cor entra depois pelo DOM: nada de
     estilo montado com texto que veio de fora. */
  const av = urlSegura(p.avatar), banner = urlSegura(p.banner);
  const n = p.cyron || {};
  const numero = (rotulo, valor) => '<div class="pf-num"><b>' + esc(valor) + "</b>" + esc(rotulo) + "</div>";
  return '<div class="pf-banner">' + (banner ? '<img src="' + banner + '" alt="">' : "") + "</div>" +
    '<div class="pf-cab">' + (av ? '<img class="pf-av" src="' + av + '" alt="">' : '<div class="pf-av"></div>') + "</div>" +
    '<div class="pf-sec"><div class="pf-nome">' + esc(p.nome || p.usuario) + (p.bot ? ' <span class="selo">BOT</span>' : "") + "</div>" +
      '<div class="pf-sub">@' + esc(p.usuario) + " · conta criada em " + dataBR(p.criada) + "</div>" +
      (p.idioma ? '<div class="pf-sub">🌐 Lê em ' + esc(p.idioma.bandeira + " " + p.idioma.nome) + "</div>" : '<div class="pf-sub">🌐 Ainda não escolheu o idioma</div>') +
    "</div>" +
    '<div class="pf-sec"><h3>Servidores em comum com a CYRON · ' + (p.comuns || []).length + "</h3>" +
      ((p.comuns || []).map((g) => {
        const ic = urlSegura(g.icone);
        return '<div class="pf-srv">' + (ic ? '<img src="' + ic + '" alt="">' : '<div class="ic">' + esc((g.nome || "?").slice(0, 1)) + "</div>") +
          '<div class="pf-srv-t"><b>' + esc(g.nome) + "</b>" + (g.dono ? '<span class="pf-tag">DONO</span>' : g.adm ? '<span class="pf-tag">ADM</span>' : "") +
          "<small>" + (g.apelido ? "“" + esc(g.apelido) + "” · " : "") + "desde " + dataBR(g.entrou) + (g.nivel !== null && g.nivel !== undefined ? " · Lv. " + esc(g.nivel) : "") + "</small></div></div>";
      }).join("") || '<div class="pf-sub">Nenhum servidor com a CYRON.</div>') +
    "</div>" +
    '<div class="pf-sec"><h3>Na CYRON</h3><div class="pf-grade">' +
      numero("cartas", n.cartas || 0) + numero("heróis diferentes", n.cartasUnicas || 0) +
      numero("dias seguidos no diário", (n.sequencia || 0) + " (melhor " + (n.melhorSequencia || 0) + ")") +
      numero("votos no top.gg", n.votos || 0) + numero("duelos vencidos", n.vitorias || 0) + numero("duelos perdidos", n.derrotas || 0) +
    "</div></div>";
}

async function abrirPerfil(u) {
  if (!/^\d{15,25}$/.test(String(u || ""))) return;
  $("perfil-corpo").innerHTML = '<div class="vazio">Carregando o perfil…</div>';
  $("perfil").hidden = false;
  try {
    const p = await api("/visao/pessoa?u=" + encodeURIComponent(u));
    $("perfil-corpo").innerHTML = htmlPerfil(p);
    const cor = corSegura(p.cor);
    if (cor && !p.banner) $("perfil-corpo").querySelector(".pf-banner").style.background = cor;
  } catch (e) {
    $("perfil-corpo").innerHTML = '<div class="vazio">Não consegui abrir o perfil: ' + esc(e.message) + "</div>";
  }
}
function fecharPerfil() { $("perfil").hidden = true; }
$("bt-perfil").addEventListener("click", () => abrirPerfil(E.canal && E.canal.usuario));
$("perfil-x").addEventListener("click", fecharPerfil);
$("perfil").addEventListener("click", (ev) => { if (ev.target.id === "perfil") fecharPerfil(); });
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !$("perfil").hidden) fecharPerfil(); });

/* ---------------- a tela presa na área visível ----------------
   No celular, o teclado abria por cima e o navegador rolava a página para
   mostrar a caixa de escrever: a barra de cima (nome, voltar, 👤) sumia, e a
   caixa subia e descia junto. Agora o app mede a área que dá para ver e cabe
   nela, e a página volta sempre para o topo: só as mensagens rolam. Quem
   estava no fim da conversa continua no fim quando o teclado abre. */
(function prenderNaTela() {
  const vv = window.visualViewport;
  if (!vv) return;
  const rolo = document.getElementById("rolo-m");
  const ajustar = () => {
    const noFim = rolo && rolo.scrollHeight - rolo.scrollTop - rolo.clientHeight < 40;
    document.documentElement.style.setProperty("--altura", Math.round(vv.height) + "px");
    if (window.scrollY || document.documentElement.scrollTop) window.scrollTo(0, 0);
    if (noFim && rolo) requestAnimationFrame(() => { rolo.scrollTop = rolo.scrollHeight; });
  };
  vv.addEventListener("resize", ajustar);
  vv.addEventListener("scroll", ajustar);
  window.addEventListener("orientationchange", ajustar);
  ajustar();
})();
