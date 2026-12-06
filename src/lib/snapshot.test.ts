import { describe, expect, it } from "vitest";
import { montarSnapshot, type EntradaSnapshot, type ProdutoBruto } from "./snapshot";

function produto(over: Partial<ProdutoBruto> = {}): ProdutoBruto {
  return {
    id: "p1",
    nome: "Caneca personalizada",
    categoriaSlug: "canecas",
    preco: 30,
    precoOriginal: null,
    ativo: true,
    destaque: false,
    requerPersonalizacao: true,
    quantidadeMinima: 1,
    diasProducaoExtra: 3,
    estoque: 10,
    estoquePorVariacao: false,
    imagens: 2,
    descricaoChars: 120,
    custoUnitario: 12,
    avaliacoes: 0,
    notaMedia: null,
    ...over,
  };
}

function entrada(over: Partial<EntradaSnapshot> = {}): EntradaSnapshot {
  return {
    data: "2026-12-06",
    fonte: "api",
    funilAtivo: true,
    diasDaJanela: 30,
    produtos: [produto()],
    categorias: [{ slug: "canecas", label: "Canecas", produtos: 1 }],
    itensVendidos: [],
    funil: [],
    sessoesDia: 0,
    pedidosNaJanela: 0,
    faturamento: 0,
    devolucoes: 0,
    cuponsAtivos: 0,
    freteGratisAcimaDe: null,
    taxaGatewayPct: null,
    funilMedindoDesde: null,
    funilDiasComEvento: null,
    alertas: null,
    ...over,
  };
}

describe("montarSnapshot", () => {
  it("soma unidades e receita por produto e conta pedido uma vez só", () => {
    const s = montarSnapshot(
      entrada({
        itensVendidos: [
          { produtoId: "p1", pedidoId: "o1", quantidade: 2, precoUnitario: 30 },
          // Mesmo pedido, outra variação do mesmo produto: 1 pedido, 3 unidades.
          { produtoId: "p1", pedidoId: "o1", quantidade: 1, precoUnitario: 30 },
          { produtoId: "p1", pedidoId: "o2", quantidade: 1, precoUnitario: 25 },
        ],
        pedidosNaJanela: 2,
        faturamento: 115,
      })
    );
    expect(s.produtos[0].unidades_vendidas).toBe(4);
    expect(s.produtos[0].pedidos).toBe(2);
    expect(s.produtos[0].receita).toBe(115);
    expect(s.loja.unidades).toBe(4);
    expect(s.loja.ticket_medio).toBe(57.5);
  });

  it("devolve null em vez de zero quando não há base pra dividir", () => {
    const s = montarSnapshot(entrada());
    expect(s.loja.ticket_medio).toBeNull();
    expect(s.loja.taxa_devolucao_pct).toBeNull();
    expect(s.produtos[0].conversao_pct).toBeNull();
  });

  it("não reporta funil quando o funil está desligado", () => {
    const s = montarSnapshot(
      entrada({
        funilAtivo: false,
        sessoesDia: null,
        funil: [{ tipo: "produto_visto", produtoId: "p1", eventos: 50 }],
      })
    );
    expect(s.produtos[0].visitantes).toBeNull();
    expect(s.loja.visitantes_dia).toBeNull();
    expect(s.loja.checkout_iniciado).toBeNull();
  });

  it("calcula visitantes, conversão e checkout do funil", () => {
    const s = montarSnapshot(
      entrada({
        funil: [
          { tipo: "produto_visto", produtoId: "p1", eventos: 40 },
          { tipo: "carrinho_add", produtoId: "p1", eventos: 8 },
          { tipo: "checkout_iniciado", produtoId: "", eventos: 5 },
        ],
        sessoesDia: 60,
        pedidosNaJanela: 3,
        itensVendidos: [{ produtoId: "p1", pedidoId: "o1", quantidade: 4, precoUnitario: 30 }],
      })
    );
    expect(s.produtos[0].visitantes).toBe(40);
    expect(s.produtos[0].carrinho_adds).toBe(8);
    expect(s.produtos[0].conversao_pct).toBe(10);
    expect(s.loja.visitantes_dia).toBe(2);
    expect(s.loja.checkout_iniciado).toBe(5);
    expect(s.loja.conversao_pct).toBe(5);
  });

  it("distingue 'sem alerta' de 'view ausente'", () => {
    expect(montarSnapshot(entrada()).alertas).toBeNull();
    expect(montarSnapshot(entrada({ alertas: [] })).alertas).toEqual([]);
  });

  it("repassa a cobertura do funil pra loja", () => {
    const s = montarSnapshot(entrada({ funilMedindoDesde: "2026-10-16", funilDiasComEvento: 22 }));
    expect(s.loja.funil_medindo_desde).toBe("2026-10-16");
    expect(s.loja.funil_dias_com_evento).toBe(22);
  });

  it("margem é null sem custo cadastrado, nunca 100%", () => {
    const s = montarSnapshot(entrada({ produtos: [produto({ custoUnitario: null })] }));
    expect(s.produtos[0].margem_pct).toBeNull();
    expect(s.produtos[0].custo_unitario).toBeNull();
  });

  it("margem sai do preço de venda quando há custo", () => {
    const s = montarSnapshot(entrada());
    expect(s.produtos[0].margem_pct).toBe(60);
  });

  it("ignora preço 'de' menor ou igual ao preço atual", () => {
    const comDesconto = montarSnapshot(entrada({ produtos: [produto({ precoOriginal: 50 })] }));
    expect(comDesconto.produtos[0].desconto_pct).toBe(40);
    const semDesconto = montarSnapshot(entrada({ produtos: [produto({ precoOriginal: 25 })] }));
    expect(semDesconto.produtos[0].desconto_pct).toBeNull();
  });
});
