# Quiz — Curso de Inteligência Cibernética

Sistema online de quizzes com **painel do professor** e **tela de participação do aluno**. Funciona no celular e no computador.

- **Node.js 22.13+**. Localmente usa o SQLite embutido no Node (arquivo `data/quiz.db`), sem instalar nada.
- **Na hospedagem**, defina `DATABASE_URL` para usar PostgreSQL (quizzes, gabaritos, respostas e notas ficam salvos mesmo se o servidor reiniciar).
- **Correção no servidor**: os gabaritos e o ranking só aparecem para o professor dono do quiz.

## Como rodar

```bash
npm start
# abra http://localhost:3000
```

No primeiro acesso, use a conta inicial de **Administrador Geral**:

| Usuário | Senha      |
|---------|------------|
| `admin` | `admin123` |

O sistema pede uma nova senha logo no primeiro login. Para definir outra senha inicial, use `ADMIN_USER`/`ADMIN_PASSWORD` antes de iniciar o servidor pela primeira vez.

### Variáveis de ambiente

| Variável | Padrão | Para que serve |
|---|---|---|
| `PORT` | `3000` | Porta HTTP |
| `DATABASE_URL` | — | Conexão PostgreSQL. Se vazio, usa SQLite local |
| `DB_PATH` | `./data/quiz.db` | Arquivo do banco SQLite (quando não há `DATABASE_URL`) |
| `ADMIN_USER` / `ADMIN_PASSWORD` | `admin` / `admin123` | Conta inicial (criada só se não existir um administrador) |
| `ANTHROPIC_API_KEY` | — | Liga a correção das respostas escritas por IA (recomendado) |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | Modelo usado na correção por IA |
| `COOKIE_SECURE` | — | Use `1` quando o site estiver em HTTPS |

## Publicar na internet

### Vercel + GitHub

O projeto já vem pronto para a Vercel (`vercel.json` e `api/index.js`). Na Vercel o servidor roda como função: o SQLite não serve lá, então é **obrigatório** conectar um PostgreSQL.

1. Envie o código para um repositório no GitHub. O `.gitignore` já impede o envio de `data/`, `*.db` e `node_modules`.
2. Na Vercel: **Add New → Project**, importe o repositório. Em *Framework Preset* deixe **Other**. Não mude os comandos de build.
3. Antes do primeiro deploy (ou logo depois), no projeto: **Storage → Create Database → Neon (Postgres)** e conecte ao projeto. Isso cria a variável `DATABASE_URL` sozinho.
4. Em **Settings → Environment Variables**, adicione:
   - `ADMIN_PASSWORD`: senha inicial forte para o usuário `admin` (senão ela será `admin123`).
   - `ANTHROPIC_API_KEY` (opcional): liga a correção por IA.
5. **Deployments → Redeploy** para aplicar as variáveis. Abra o endereço `https://seu-projeto.vercel.app`, entre com `admin` e troque a senha.

Cada `git push` na branch principal publica uma nova versão automaticamente. O cookie seguro (`COOKIE_SECURE`) já é ligado sozinho na Vercel.

Diferenças em relação a um servidor comum: o limite de tentativas de login fica na memória de cada instância (vale como proteção básica), e uma correção interrompida é retomada sozinha quando o professor abre a tela de resultados.

### Render (gratuito) — recomendado
O arquivo `render.yaml` cria tudo de uma vez: o serviço web e um PostgreSQL gratuitos.
1. Envie este código para um repositório no GitHub.
2. No Render: **New → Blueprint**, escolha o repositório e confirme.
3. Em *quiz-ciber → Environment*, veja a senha gerada em `ADMIN_PASSWORD`. Entre com o usuário `admin` e essa senha. O sistema pede uma senha nova no primeiro acesso.

Limites do plano gratuito: o serviço "dorme" após 15 minutos sem uso, e o primeiro acesso depois disso leva uns 50 segundos. O banco gratuito do Render **expira 30 dias** após a criação. Para uso contínuo, troque `DATABASE_URL` por um PostgreSQL permanente (por exemplo, Neon ou Supabase, que também têm plano grátis) ou mude para um plano pago.

### Outras opções

O link dos alunos é gerado a partir do endereço do site (ex.: `https://quiz.suaescola.com.br/q/abc123`). Por isso o servidor precisa estar acessível pela internet. Opções:

- **Docker** (VPS, Railway, Render, Fly.io etc.):
  ```bash
  docker build -t quiz-ciber .
  docker run -d -p 80:3000 -v quiz-dados:/app/data -e COOKIE_SECURE=1 -e ANTHROPIC_API_KEY=... quiz-ciber
  ```
- **Railway e similares sem Docker**: comando de início `npm start`, Node 22.13+, e `DATABASE_URL` apontando para um PostgreSQL.

Coloque o site atrás de HTTPS. As plataformas acima já oferecem HTTPS; numa VPS use Caddy ou Nginx. Com HTTPS ativo, defina `COOKIE_SECURE=1`.

**Backup:** copie o arquivo `data/quiz.db` (e os arquivos `-wal`/`-shm`, se existirem) com o servidor parado.

## Como usar

### Administrador Geral
1. **Gerenciar professores** → cadastre nome, usuário e senha inicial de cada Professor Administrador.
2. Para editar os dados, redefinir a senha ou **desativar** um professor, use a mesma tela. Um professor desativado perde o acesso na hora, e os links de quizzes já publicados continuam funcionando para os alunos.

### Professor Administrador
1. **Meus quizzes → Novo quiz** (um por tema, aula ou turma).
2. **Adicionar pergunta** e escolha o tipo:
   - **Resposta escrita**: preencha o enunciado, os pontos, o gabarito e os conceitos essenciais (um por linha). Use `|` para formas alternativas do mesmo conceito, por exemplo `autenticação em dois fatores | 2FA | MFA`. No campo de sinônimos, use `termo = sinônimo1, sinônimo2`. Uma linha sem `=` é aceita como resposta completa equivalente.
   - **Múltipla escolha**: preencha o enunciado, os pontos e as alternativas (duas ou mais). Marque exatamente uma como correta.
3. Reordene as perguntas com ↑ ↓. A publicação fica bloqueada enquanto alguma pergunta estiver incompleta.
4. **Publicar quiz** → copie o link e envie aos alunos.
5. **Respostas e ranking**: mostra a posição, o nome do aluno, os pontos por pergunta, a pontuação e o total possível. Alunos empatados ficam na mesma posição. Clique em um aluno para ver as respostas, o gabarito e a justificativa, e para **revisar a nota** das respostas escritas. O ranking se atualiza na hora. Também é possível baixar o ranking em CSV.
6. **Encerrar quiz** bloqueia novos envios. **Reabrir** volta a aceitar respostas.

### Aluno
Abre o link, informa o nome e clica em **Começar quiz**. As perguntas aparecem uma por vez, com o progresso ("Pergunta 2 de 10"). O botão **Enviar resposta** só fica ativo quando há resposta. No fim aparece "Quiz concluído. Suas respostas foram enviadas." Se a página for recarregada, o quiz continua de onde parou.

## Correção automática

- **Múltipla escolha**: compara a alternativa escolhida com o gabarito. Acerto vale a pontuação integral; erro vale zero.
- **Resposta escrita**:
  - **Com `ANTHROPIC_API_KEY`** (recomendado): a IA compara o sentido da resposta com o gabarito e os conceitos essenciais. Ela aceita sinônimos e formulações equivalentes e só conta um conceito usado corretamente. Dá nota integral, parcial ou zero, com uma justificativa curta. Se a IA estiver fora do ar, o sistema usa a correção por conceitos.
  - **Sem chave**: correção por conceitos em português. Ela considera acentos, plurais e variações das palavras, sinônimos cadastrados, pequenos erros de digitação e negações ("não é engenharia social" não ganha ponto). A nota é proporcional aos conceitos encontrados. Esse modo compara palavras, não o sentido, então revise as notas parciais quando necessário.

Em qualquer caso, o professor pode revisar a nota, restaurar a nota automática ou pedir uma nova correção.

## Testes

```bash
npm test   # fluxo completo via API: 44 verificações
```

## Estrutura

```
server.js        servidor HTTP, autenticação, API e regras
api/index.js     entrada da função na Vercel (usa o mesmo server.js)
vercel.json      rotas, arquivos estáticos e cabeçalhos na Vercel
db.js            banco de dados (SQLite local ou PostgreSQL)
grader.js        correção das respostas escritas (IA + conceitos)
public/          painel do professor (index.html, app.js) e tela do aluno (aluno.html, aluno.js)
test/e2e.js      teste ponta a ponta
Dockerfile
```
