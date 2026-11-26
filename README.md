# ScrobblePress

Dashboard local e interativo para explorar seu histórico musical do **Last.fm**, construído com **Node.js + SQLite nativo (`node:sqlite`)** e **zero dependências externas**.

Importe um arquivo `.csv` exportado ou conecte diretamente sua conta do Last.fm pela API oficial para acompanhar audições, hábitos por hora e calendário anual, marcos históricos, descobertas e detalhes profundos de artistas, álbuns e faixas.

---

## Principais recursos

- **Sincronização direta com a API do Last.fm**: conecte seu usuário (e API Key gratuita) para baixar todo o histórico ou fazer atualizações rápidas incrementais, com indicador **Tocando agora** ao vivo.
- **Importação de CSV (drag-and-drop ou pasta local)**: suporte completo a CSVs de histórico do Last.fm (incluindo arquivos grandes com dezenas de milhares de scrobbles), com detecção automática de CSV na raiz do projeto.
- **Banco local SQLite (`data/lastfm.db`)**: todas as buscas, filtros e agregações rodam localmente em milissegundos usando `node:sqlite` (WAL mode), mantendo seus dados 100% no seu computador.
- **4 visualizações analíticas**:
  - **Visão Geral**: 6 KPIs principais, linha do tempo interativa em SVG (`Auto / Mês / Semana / Dia`) e rankings de Artistas, Álbuns e Faixas (`Top 10 / Top 20`).
  - **Hábitos**: calendário heatmap anual (estilo 52 semanas), relógio 24h e ritmo semanal clicáveis para filtrar qualquer recorte.
  - **Descobertas**: diversidade musical, novos artistas descobertos por ano, dias de maratona, memória *"Neste dia"* e marcos da jornada.
  - **Histórico**: tabela paginada e ordenável com exportação do recorte atual em **CSV** ou **JSON**.
- **Painel de detalhes & Regras de álbum**: clique em qualquer artista, álbum ou faixa para abrir o drawer lateral com linha mensal; crie regras personalizadas para preencher automaticamente álbuns vazios.
- **Tema claro & escuro (*Noite*)**, atalhos de teclado (`/` para buscar, `←`/`→` para paginar, `Esc` para fechar painéis) e sincronização de filtros na URL.

---

## Requisitos

- **Node.js `>= 22.5.0`** (recomendado **Node.js 24+**, pois utiliza o módulo nativo `node:sqlite`).
- Nenhuma instalação de pacotes (`npm install`) é necessária.

---

## Como rodar

1. Clone o repositório:

```bash
git clone https://github.com/bernardomcma/scrobblepress.git
cd scrobblepress
```

2. (Opcional) Copie `.env.example` para `.env` se quiser definir porta ou `LASTFM_API_KEY` via ambiente:

```bash
cp .env.example .env
```

3. Inicie o servidor:

```bash
npm start
```

4. Acesse **`http://localhost:3000`** no navegador.

---

## Como carregar seus scrobbles

Você tem duas opções logo na tela inicial:

### Opção 1: Sincronizar direto pela API do Last.fm
1. Clique em **Sincronizar Last.fm** no cabeçalho (ou no cartão de boas-vindas).
2. Crie uma API Key gratuita em [`last.fm/api/account/create`](https://www.last.fm/api/account/create).
3. Informe seu **usuário do Last.fm** e cole a **API Key** (ela fica salva apenas no seu `data/lastfm.db` local).
4. Escolha **Completa (todo histórico)** na primeira vez e **Atualização rápida (novas)** nas próximas.

### Opção 2: Importar arquivo CSV
- Clique em **Importar CSV** ou arraste o `.csv` para qualquer lugar da janela.
- Você também pode colocar um arquivo `recenttracks-<seu_usuario>-*.csv` na raiz do projeto antes de iniciar o servidor — ele será importado automaticamente na inicialização.

---

## Estrutura do projeto

```text
scrobblepress/
├── server.js          # Servidor HTTP nativo e rotas REST da API
├── src/
│   ├── analytics.js   # Consultas SQL de KPIs, rankings, hábitos e insights
│   ├── csv.js         # Parser/serializador RFC-4180 e normalização de texto
│   ├── db.js          # Schema SQLite, deduplicação e regras de álbum
│   └── lastfm.js      # Cliente da API do Last.fm e gerenciador de sync
├── public/
│   ├── index.html     # Estrutura da interface
│   ├── styles.css     # Tema editorial claro/escuro e layout responsivo
│   └── app.js         # Estado, gráficos SVG, drawer, modais e atalhos
├── .env.example       # Exemplo de variáveis de ambiente opcionais
├── package.json       # Scripts npm (zero dependências)
└── LICENSE            # Licença MIT
```

---

## Endpoints da API local

| Método | Rota | Descrição |
| --- | --- | --- |
| `GET` | `/api/meta` | Metadados da base carregada, anos disponíveis e total de regras |
| `GET` | `/api/overview` | KPIs principais do recorte filtrado |
| `GET` | `/api/rankings` | Top artistas, álbuns e faixas |
| `GET` | `/api/timeline` | Série temporal (`auto`, `day`, `week`, `month`, `year`) |
| `GET` | `/api/habits` | Distribuição por hora, dia da semana e heatmap anual |
| `GET` | `/api/insights` | Diversidade, descobertas anuais, maratonas, neste dia e marcos |
| `GET` | `/api/entity` | Detalhes profundos de um artista, álbum ou faixa |
| `GET` | `/api/scrobbles` | Histórico paginado e ordenável |
| `GET` | `/api/export` | Exportação do recorte filtrado em `csv` ou `json` |
| `POST` | `/api/upload` | Importação de CSV |
| `GET/POST/DELETE` | `/api/overrides` | Gerenciamento das regras de inferência de álbum |
| `GET/POST` | `/api/lastfm/*` | Status, sincronização, cancelamento e *Tocando agora* |

---

## Privacidade

Todo o processamento e armazenamento ocorre **100% localmente** em `data/lastfm.db` (arquivo ignorado no `.gitignore`). Nenhuma informação pessoal ou chave de API é enviada para servidores de terceiros além das chamadas diretas à API oficial do Last.fm quando você aciona a sincronização.

---

## Licença

Distribuído sob a licença [MIT](LICENSE).
