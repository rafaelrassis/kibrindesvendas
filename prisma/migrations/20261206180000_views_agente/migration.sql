-- Views de leitura pros agentes (repo agenteskibrindes).
--
-- O role `agentes_ro` não tem SELECT em nenhuma tabela: a liberação é por
-- view, nunca por tabela. Duas razões:
--
-- 1. PII. Pedido carrega o endereço congelado da entrega, CarrinhoVisitante
--    tem e-mail e telefone, ConfiguracaoLoja guarda token de transportadora
--    em texto. Nada disso tem uso pro agente.
-- 2. Injeção. Avaliacao.comentario, Personalizacao.briefing e
--    Pedido.motivoDevolucao são texto escrito por cliente. Texto de terceiro
--    entrando num prompt que decide preço é vetor de ataque, não dado.
--
-- Tabela nova nasce invisível (o DEFAULT PRIVILEGES foi revogado de
-- propósito). Pra liberar, acrescente à view — ou crie outra.

CREATE OR REPLACE VIEW agente_categoria AS
SELECT c.id, c.slug, c.label, COUNT(p.id)::int AS produtos
FROM "Categoria" c
LEFT JOIN "Produto" p ON p."categoriaId" = c.id
GROUP BY c.id, c.slug, c.label;

CREATE OR REPLACE VIEW agente_produto AS
SELECT
  p.id,
  p.nome,
  c.slug AS categoria,
  p.descricao,
  p."descricaoDetalhada",
  p.preco,
  p."precoOriginal",
  p.ativo,
  p.destaque,
  p."destaqueCategoria",
  p."requerPersonalizacao",
  p."quantidadeMinima",
  p."quantidadePersonalizavel",
  p."diasProducaoExtra",
  -- Produto com grade usa a soma das combinações; sem grade, o campo único.
  -- null nos dois casos = estoque não controlado, não "esgotado".
  COALESCE(
    (SELECT SUM(ev.estoque)::int FROM "EstoqueVariacao" ev WHERE ev."produtoId" = p.id),
    p.estoque
  ) AS estoque,
  (SELECT COUNT(*) FROM "EstoqueVariacao" ev WHERE ev."produtoId" = p.id) > 0 AS estoque_por_variacao,
  -- array_length devolve NULL em array vazio; aqui 0 é o número certo, e
  -- NULL significaria "não sei quantas fotos", que seria mentira.
  COALESCE(array_length(p.imagens, 1), 0) AS imagens,
  (p.video IS NOT NULL) AS tem_video,
  p."pesoMiligramas",
  p."alturaMm",
  p."larguraMm",
  p."comprimentoMm",
  -- Preço do fornecedor entra; a URL não: ela é página de terceiro, e página
  -- de terceiro lida por agente é texto não confiável.
  p."fornecedorPreco",
  p."fornecedorPrecoAnterior",
  p."fornecedorErro" IS NOT NULL AS fornecedor_com_erro,
  p."createdAt",
  p."updatedAt"
FROM "Produto" p
JOIN "Categoria" c ON c.id = p."categoriaId";

-- Custo de material por produto. Dado interno: serve pra decidir preço,
-- nunca pra entrar em título, descrição ou anúncio.
CREATE OR REPLACE VIEW agente_material AS
SELECT m."produtoId", m.nome, m.quantidade, m."custoUnitario", m."variacaoValor"
FROM "MaterialProduto" m;

CREATE OR REPLACE VIEW agente_variacao AS
SELECT v."produtoId", v.tipo, v.valores, v."precosValores", v."custosValores", v."afetaDimensao"
FROM "Variacao" v;

CREATE OR REPLACE VIEW agente_estoque_variacao AS
SELECT e."produtoId", e.combinacao, e.estoque
FROM "EstoqueVariacao" e;

-- Pedido sem nada de quem comprou: sem usuarioId, sem endereço, sem
-- pagamentoId, sem motivo de devolução (texto do cliente).
CREATE OR REPLACE VIEW agente_pedido AS
SELECT
  p.id,
  p.status::text AS status,
  p.total,
  p.frete,
  p."freteCusto",
  p."freteServico",
  p."freteGratis",
  p.desconto,
  p."cupomCodigo",
  p."taxaGatewayPct",
  p."valorReembolsado",
  p."pagamentoMock",
  p."createdAt"
FROM "Pedido" p;

CREATE OR REPLACE VIEW agente_venda_item AS
SELECT
  i."pedidoId",
  i."produtoId",
  i.quantidade,
  i."precoUnitario",
  i."custoUnitario",
  i."variacaoEscolhida",
  pe.status::text AS status,
  pe."createdAt"
FROM "ItemPedido" i
JOIN "Pedido" pe ON pe.id = i."pedidoId";

-- Nota e volume, sem o texto. O comentário é escrito por cliente: fica fora
-- por PII e por injeção, nesta ordem de importância invertida.
CREATE OR REPLACE VIEW agente_avaliacao AS
SELECT a."produtoId", a.nota, a.aprovado, a."criadoPorAdmin", a."createdAt"
FROM "Avaliacao" a;

-- Funil já agregado: a sessão é anônima, mas nem ela sai daqui.
CREATE OR REPLACE VIEW agente_funil AS
SELECT
  f.tipo,
  f.dia,
  f."produtoId",
  COUNT(*)::int AS eventos,
  COUNT(DISTINCT f.sessao)::int AS sessoes
FROM "EventoFunil" f
GROUP BY f.tipo, f.dia, f."produtoId";

-- Cupom sem usuarioId: cupom pessoal não vira lista de quem recebeu o quê.
CREATE OR REPLACE VIEW agente_cupom AS
SELECT
  c.codigo, c.tipo::text AS tipo, c.valor, c.ativo, c."validoAte",
  c."usoMaximo", c.usos, c."valorMinimoPedido", c."produtoId", c."primeiraCompra",
  (c."usuarioId" IS NOT NULL) AS pessoal,
  c."createdAt"
FROM "Cupom" c;

CREATE OR REPLACE VIEW agente_venda_shopee AS
SELECT v."produtoId", v.combinacao, v.quantidade, v."valorVenda", v."custoTotal", v."createdAt"
FROM "VendaShopee" v;

CREATE OR REPLACE VIEW agente_despesa AS
SELECT d.data, d.descricao, d.categoria, d.valor
FROM "DespesaOperacional" d;

-- Config operacional sem segredo: melhorEnvioToken e superFreteToken ficam
-- de fora, que é o motivo principal desta view existir.
CREATE OR REPLACE VIEW agente_config AS
SELECT
  cl."cepOrigem",
  cl."transportadoraAtiva"::text AS transportadora_ativa,
  cl."freteAchataFaixaPeso",
  cl."freteGratisAcimaDe",
  cl."taxaGatewayPct",
  cl."funilAtivo",
  cl."syncFornecedorAtivo",
  cl."lembreteCarrinhoAtivo",
  cl."updatedAt"
FROM "ConfiguracaoLoja" cl;

-- O role existe só no banco de produção: em shadow db, CI e dev local não há
-- `agentes_ro`, e um GRANT solto quebraria o build. As views são criadas
-- sempre; o GRANT só quando há a quem conceder.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentes_ro') THEN
    GRANT USAGE ON SCHEMA public TO agentes_ro;
    GRANT SELECT ON
      agente_categoria, agente_produto, agente_material, agente_variacao,
      agente_estoque_variacao, agente_pedido, agente_venda_item,
      agente_avaliacao, agente_funil, agente_cupom, agente_venda_shopee,
      agente_despesa, agente_config
    TO agentes_ro;
  END IF;
END
$$;
