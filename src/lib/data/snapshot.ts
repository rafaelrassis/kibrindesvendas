import "server-only";
import { prisma } from "@/lib/prisma";
import { STATUS_DE_VENDA } from "@/lib/data/dashboard";
import { getConfiguracaoLoja } from "@/lib/data/configuracao";
import { custoUnitarioDoProduto } from "@/lib/data/custo-produto";
import { controladoPorVariacao } from "@/lib/estoque-variacao";
import { JANELA_DIAS, montarSnapshot, type Alerta, type ProdutoBruto, type Snapshot } from "@/lib/snapshot";

const UM_DIA = 24 * 60 * 60 * 1000;
const FUSO = "America/Sao_Paulo";
// Mesma razão do painel: servidor em UTC marcaria uma coleta das 21h de
// Brasília com a data do dia seguinte, e o arquivo do agente é nomeado por dia.
const DIA_LOCAL = new Intl.DateTimeFormat("en-CA", {
  timeZone: FUSO,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const STATUS_DE_DEVOLUCAO = ["DEVOLUCAO_SOLICITADA", "DEVOLVIDO"] as const;

// As regras de alerta moram na view agente_alerta (migration
// 20261206190000_view_agente_alerta), não aqui: assim o agente que lê o
// endpoint e quem consulta o banco direto enxergam exatamente a mesma regra.
// Banco sem a migration aplicada devolve null — diferente de "zero alertas".
async function lerAlertas(): Promise<Alerta[] | null> {
  try {
    return await prisma.$queryRaw<Alerta[]>`
      SELECT produto_id, nome, severidade::int AS severidade, tipo, detalhe
      FROM agente_alerta
      ORDER BY severidade, tipo, nome
    `;
  } catch {
    return null;
  }
}

// Desde quando o funil mede e em quantos dias houve evento. Dia sem nenhum
// evento não vira linha, então `dias_com_evento` menor que o período é o
// sinal de loja parada — não de falha na coleta.
async function lerCoberturaDoFunil(): Promise<{ desde: string | null; dias: number | null }> {
  const linhas = await prisma.eventoFunil.groupBy({ by: ["dia"] });
  if (!linhas.length) return { desde: null, dias: 0 };
  return {
    desde: linhas.map((l) => l.dia).sort()[0],
    dias: linhas.length,
  };
}

// Snapshot operacional da loja pros agentes. Só leitura e só agregado: nenhum
// dado de cliente (nome, e-mail, CPF, endereço, telefone) sai daqui — o funil
// já é anônimo por construção e pedido entra apenas somado.
export async function getSnapshotDaLoja(): Promise<Snapshot> {
  const inicio = new Date(Date.now() - JANELA_DIAS * UM_DIA);
  const config = await getConfiguracaoLoja();

  const [
    produtos,
    categorias,
    itens,
    pedidos,
    devolucoes,
    funil,
    sessoes,
    avaliacoes,
    cuponsAtivos,
    alertas,
    cobertura,
  ] = await Promise.all([
      prisma.produto.findMany({
        orderBy: { nome: "asc" },
        select: {
          id: true,
          nome: true,
          categoriaId: true,
          preco: true,
          precoOriginal: true,
          ativo: true,
          destaque: true,
          requerPersonalizacao: true,
          quantidadeMinima: true,
          diasProducaoExtra: true,
          estoque: true,
          imagens: true,
          descricao: true,
          descricaoDetalhada: true,
          estoqueVariacoes: { select: { combinacao: true, estoque: true } },
          materiais: { select: { quantidade: true, custoUnitario: true, variacaoValor: true } },
          variacoes: { select: { tipo: true, custosValores: true } },
        },
      }),
      prisma.categoria.findMany({
        orderBy: { label: "asc" },
        select: { id: true, slug: true, label: true, _count: { select: { produtos: true } } },
      }),
      prisma.itemPedido.findMany({
        where: { pedido: { createdAt: { gte: inicio }, status: { in: STATUS_DE_VENDA } } },
        select: { produtoId: true, pedidoId: true, quantidade: true, precoUnitario: true },
      }),
      prisma.pedido.aggregate({
        where: { createdAt: { gte: inicio }, status: { in: STATUS_DE_VENDA } },
        _count: { _all: true },
        _sum: { total: true, frete: true },
      }),
      prisma.pedido.count({
        where: { createdAt: { gte: inicio }, status: { in: [...STATUS_DE_DEVOLUCAO] } },
      }),
      config.funilAtivo
        ? prisma.eventoFunil.groupBy({
            by: ["tipo", "produtoId"],
            where: { criadoEm: { gte: inicio } },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      // Uma linha por sessão/dia: é o mais perto de "visitante" que o funil
      // anônimo permite, sem cookie nem identificação.
      config.funilAtivo
        ? prisma.eventoFunil.groupBy({
            by: ["sessao", "dia"],
            where: { criadoEm: { gte: inicio }, tipo: "produto_visto" },
          })
        : Promise.resolve([]),
      prisma.avaliacao.groupBy({
        by: ["produtoId"],
        where: { aprovado: true },
        _count: { _all: true },
        _avg: { nota: true },
      }),
      prisma.cupom.count({
        where: { ativo: true, OR: [{ validoAte: null }, { validoAte: { gte: new Date() } }] },
      }),
      lerAlertas(),
      config.funilAtivo ? lerCoberturaDoFunil() : Promise.resolve({ desde: null, dias: null }),
    ]);

  const slugPorId = new Map(categorias.map((c) => [c.id, c.slug]));
  const avaliacaoPorProduto = new Map(avaliacoes.map((a) => [a.produtoId, a]));

  const brutos: ProdutoBruto[] = produtos.map((p) => {
    const porVariacao = controladoPorVariacao(p);
    const avaliacao = avaliacaoPorProduto.get(p.id);
    return {
      id: p.id,
      nome: p.nome,
      categoriaSlug: slugPorId.get(p.categoriaId) ?? "",
      preco: Number(p.preco),
      precoOriginal: p.precoOriginal === null ? null : Number(p.precoOriginal),
      ativo: p.ativo,
      destaque: p.destaque,
      requerPersonalizacao: p.requerPersonalizacao,
      quantidadeMinima: p.quantidadeMinima,
      diasProducaoExtra: p.diasProducaoExtra,
      estoque: porVariacao
        ? p.estoqueVariacoes.reduce((s, v) => s + v.estoque, 0)
        : p.estoque,
      estoquePorVariacao: porVariacao,
      imagens: p.imagens.length,
      descricaoChars: p.descricao.length + (p.descricaoDetalhada?.length ?? 0),
      // Sem material cadastrado não existe custo conhecido — null, não zero,
      // senão a margem sairia como 100% e o agente de vendas acharia folga
      // que não existe.
      custoUnitario: p.materiais.length ? custoUnitarioDoProduto(p, {}) : null,
      avaliacoes: avaliacao?._count._all ?? 0,
      notaMedia: avaliacao?._avg.nota ?? null,
    };
  });

  const faturamento = Number(pedidos._sum.total ?? 0) - Number(pedidos._sum.frete ?? 0);

  return montarSnapshot({
    data: DIA_LOCAL.format(new Date()),
    fonte: "api",
    funilAtivo: config.funilAtivo,
    diasDaJanela: JANELA_DIAS,
    produtos: brutos,
    categorias: categorias.map((c) => ({ slug: c.slug, label: c.label, produtos: c._count.produtos })),
    itensVendidos: itens.map((i) => ({
      produtoId: i.produtoId,
      pedidoId: i.pedidoId,
      quantidade: i.quantidade,
      precoUnitario: Number(i.precoUnitario),
    })),
    funil: funil.map((f) => ({ tipo: f.tipo, produtoId: f.produtoId, eventos: f._count._all })),
    sessoesDia: config.funilAtivo ? sessoes.length : null,
    pedidosNaJanela: pedidos._count._all,
    // Faturamento de produto: o frete cobrado sai da conta, senão margem e
    // ticket médio ficam inflados pelo que foi repassado à transportadora.
    faturamento,
    devolucoes,
    cuponsAtivos,
    freteGratisAcimaDe: config.freteGratisAcimaDe,
    taxaGatewayPct: config.taxaGatewayPct,
    funilMedindoDesde: cobertura.desde,
    funilDiasComEvento: cobertura.dias,
    alertas,
  });
}
