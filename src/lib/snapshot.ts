// Montagem do snapshot consumido pelos agentes (repo agenteskibrindes).
//
// Aqui só aritmética sobre dados já normalizados — nada de Prisma, pra o
// cálculo ser testável sem banco (mesma divisão de dre.ts / data/dre.ts).
//
// Regra herdada dos agentes: número que a loja não tem é `null`, nunca 0 e
// nunca estimativa. Quem lê o snapshot decide o que fazer com a lacuna.

export const JANELA_DIAS = 30;

export type LinhaItemVendido = {
  produtoId: string;
  pedidoId: string;
  quantidade: number;
  precoUnitario: number;
};

export type LinhaFunil = {
  tipo: string;
  produtoId: string;
  eventos: number;
};

export type ProdutoBruto = {
  id: string;
  nome: string;
  categoriaSlug: string;
  preco: number;
  precoOriginal: number | null;
  ativo: boolean;
  destaque: boolean;
  requerPersonalizacao: boolean;
  quantidadeMinima: number;
  diasProducaoExtra: number;
  // null = estoque não controlado. Produto com grade é a soma das combinações.
  estoque: number | null;
  estoquePorVariacao: boolean;
  imagens: number;
  descricaoChars: number;
  custoUnitario: number | null;
  avaliacoes: number;
  notaMedia: number | null;
};

export type ProdutoSnapshot = {
  id: string;
  nome: string;
  categoria: string;
  preco: number;
  preco_original: number | null;
  desconto_pct: number | null;
  ativo: boolean;
  destaque: boolean;
  personalizavel: boolean;
  minimo_unidades: number;
  dias_producao_extra: number;
  estoque: number | null;
  estoque_por_variacao: boolean;
  imagens: number;
  descricao_chars: number;
  custo_unitario: number | null;
  margem_pct: number | null;
  visitantes: number | null;
  carrinho_adds: number | null;
  conversao_pct: number | null;
  unidades_vendidas: number;
  pedidos: number;
  receita: number;
  avaliacoes: number;
  nota_media: number | null;
};

export type Alerta = {
  produto_id: string;
  nome: string;
  severidade: number;
  tipo: string;
  detalhe: string | null;
};

export type LojaSnapshot = {
  produtos_total: number;
  produtos_ativos: number;
  categorias_total: number;
  pedidos: number;
  unidades: number;
  faturamento: number;
  ticket_medio: number | null;
  taxa_devolucao_pct: number | null;
  visitantes_dia: number | null;
  checkout_iniciado: number | null;
  conversao_pct: number | null;
  cupons_ativos: number;
  frete_gratis_acima_de: number | null;
  taxa_gateway_pct: number | null;
  // Desde quando o funil mede, e em quantos dias houve algum evento. Sem
  // isso, "32 sessões" não diz se a amostra é de uma semana ou de dois meses
  // — e metade dos dias sem nenhum evento é informação, não ausência dela.
  funil_medindo_desde: string | null;
  funil_dias_com_evento: number | null;
};

export type Snapshot = {
  data: string;
  fonte: string;
  janela_dias: number;
  funil_ativo: boolean;
  loja: LojaSnapshot;
  categorias: { slug: string; label: string; produtos: number }[];
  produtos: ProdutoSnapshot[];
  // Vem da view agente_alerta: regra pura em SQL, uma fonte só pros agentes e
  // pra quem consulta o banco direto. null = a view ainda não existe neste
  // banco (migration não aplicada), que é diferente de "nenhum alerta".
  alertas: Alerta[] | null;
};

function duasCasas(n: number): number {
  return Math.round(n * 100) / 100;
}

// Divisão que não finge resultado: denominador zerado devolve null em vez de
// 0 ou NaN, senão "0% de conversão" e "conversão desconhecida" viram a mesma
// coisa no relatório do agente.
function pct(parte: number, total: number): number | null {
  if (!total) return null;
  return duasCasas((parte / total) * 100);
}

export type EntradaSnapshot = {
  data: string;
  fonte: string;
  funilAtivo: boolean;
  diasDaJanela: number;
  produtos: ProdutoBruto[];
  categorias: { slug: string; label: string; produtos: number }[];
  itensVendidos: LinhaItemVendido[];
  funil: LinhaFunil[];
  // Sessões distintas por dia na janela (uma linha por sessão/dia), já
  // contadas no banco. null = funil desligado, não "ninguém entrou".
  sessoesDia: number | null;
  pedidosNaJanela: number;
  faturamento: number;
  devolucoes: number;
  cuponsAtivos: number;
  freteGratisAcimaDe: number | null;
  taxaGatewayPct: number | null;
  funilMedindoDesde: string | null;
  funilDiasComEvento: number | null;
  alertas: Alerta[] | null;
};

export function montarSnapshot(e: EntradaSnapshot): Snapshot {
  const porProduto = new Map<string, { unidades: number; receita: number; pedidos: Set<string> }>();
  for (const item of e.itensVendidos) {
    const acc = porProduto.get(item.produtoId) ?? { unidades: 0, receita: 0, pedidos: new Set<string>() };
    acc.unidades += item.quantidade;
    acc.receita += item.quantidade * item.precoUnitario;
    acc.pedidos.add(item.pedidoId);
    porProduto.set(item.produtoId, acc);
  }

  const funilPorProduto = new Map<string, { vistos: number; adds: number }>();
  let checkout = 0;
  for (const linha of e.funil) {
    if (linha.tipo === "checkout_iniciado") {
      checkout += linha.eventos;
      continue;
    }
    if (!linha.produtoId) continue;
    const acc = funilPorProduto.get(linha.produtoId) ?? { vistos: 0, adds: 0 };
    if (linha.tipo === "produto_visto") acc.vistos += linha.eventos;
    if (linha.tipo === "carrinho_add") acc.adds += linha.eventos;
    funilPorProduto.set(linha.produtoId, acc);
  }

  const produtos: ProdutoSnapshot[] = e.produtos.map((p) => {
    const venda = porProduto.get(p.id);
    const f = e.funilAtivo ? (funilPorProduto.get(p.id) ?? { vistos: 0, adds: 0 }) : null;
    const unidades = venda?.unidades ?? 0;
    const receita = duasCasas(venda?.receita ?? 0);
    return {
      id: p.id,
      nome: p.nome,
      categoria: p.categoriaSlug,
      preco: duasCasas(p.preco),
      preco_original: p.precoOriginal === null ? null : duasCasas(p.precoOriginal),
      // Só é desconto se o "de" é maior que o preço atual — "de" mal cadastrado
      // (igual ou menor) não vira desconto negativo no relatório.
      desconto_pct:
        p.precoOriginal !== null && p.precoOriginal > p.preco
          ? pct(p.precoOriginal - p.preco, p.precoOriginal)
          : null,
      ativo: p.ativo,
      destaque: p.destaque,
      personalizavel: p.requerPersonalizacao,
      minimo_unidades: p.quantidadeMinima,
      dias_producao_extra: p.diasProducaoExtra,
      estoque: p.estoque,
      estoque_por_variacao: p.estoquePorVariacao,
      imagens: p.imagens,
      descricao_chars: p.descricaoChars,
      custo_unitario: p.custoUnitario === null ? null : duasCasas(p.custoUnitario),
      // Margem de contribuição sobre o preço de venda, só com custo de
      // material cadastrado. Sem material, null — não é margem 100%.
      margem_pct: p.custoUnitario === null || !p.preco ? null : pct(p.preco - p.custoUnitario, p.preco),
      visitantes: f ? f.vistos : null,
      carrinho_adds: f ? f.adds : null,
      conversao_pct: f ? pct(unidades, f.vistos) : null,
      unidades_vendidas: unidades,
      pedidos: venda ? venda.pedidos.size : 0,
      receita,
      avaliacoes: p.avaliacoes,
      nota_media: p.notaMedia === null ? null : duasCasas(p.notaMedia),
    };
  });

  const loja: LojaSnapshot = {
    produtos_total: e.produtos.length,
    produtos_ativos: e.produtos.filter((p) => p.ativo).length,
    categorias_total: e.categorias.length,
    pedidos: e.pedidosNaJanela,
    unidades: e.itensVendidos.reduce((s, i) => s + i.quantidade, 0),
    faturamento: duasCasas(e.faturamento),
    ticket_medio: e.pedidosNaJanela ? duasCasas(e.faturamento / e.pedidosNaJanela) : null,
    taxa_devolucao_pct: pct(e.devolucoes, e.pedidosNaJanela),
    visitantes_dia:
      e.sessoesDia === null || !e.diasDaJanela ? null : duasCasas(e.sessoesDia / e.diasDaJanela),
    checkout_iniciado: e.funilAtivo ? checkout : null,
    conversao_pct: e.funilAtivo && e.sessoesDia !== null ? pct(e.pedidosNaJanela, e.sessoesDia) : null,
    cupons_ativos: e.cuponsAtivos,
    frete_gratis_acima_de: e.freteGratisAcimaDe === null ? null : duasCasas(e.freteGratisAcimaDe),
    taxa_gateway_pct: e.taxaGatewayPct === null ? null : duasCasas(e.taxaGatewayPct),
    funil_medindo_desde: e.funilMedindoDesde,
    funil_dias_com_evento: e.funilDiasComEvento,
  };

  return {
    data: e.data,
    fonte: e.fonte,
    janela_dias: e.diasDaJanela,
    funil_ativo: e.funilAtivo,
    loja,
    categorias: e.categorias,
    produtos,
    alertas: e.alertas,
  };
}
