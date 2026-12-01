import { useEffect, useState } from "react";

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:8080/api";
const SHOW_DEMO_CONTROLS =
  import.meta.env.DEV || import.meta.env.VITE_SHOW_DEMO_CONTROLS === "true";

const formatBRL = (value) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);

const formatDateTime = (isoString) => {
  if (!isoString) return "";
  return new Date(isoString).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

export default function App() {
  const [products, setProducts] = useState([]);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("Todos");
  const [cart, setCart] = useState([]);

  // Sessão isolada por aba (sessionStorage permite logar usuários diferentes em abas lado a lado)
  const [token, setToken] = useState(() => sessionStorage.getItem("auth_token") || "");
  const [user, setUser] = useState(() => {
    try {
      const saved = sessionStorage.getItem("auth_user");
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState("login"); // "login" | "register"
  const [authError, setAuthError] = useState("");
  const [authForm, setAuthForm] = useState({ name: "", email: "", password: "" });

  const [isNewProdOpen, setIsNewProdOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState(null);
  const [checkoutLogs, setCheckoutLogs] = useState([]);
  const [submitting, setSubmitting] = useState(false);

  const [newForm, setNewForm] = useState({
    name: "",
    description: "",
    price: "",
    stock: "1",
    category: "Eletrônicos",
    image: null,
  });

  const [editForm, setEditForm] = useState({
    id: null,
    name: "",
    description: "",
    price: "",
    stock: "",
    category: "",
    image: null,
  });

  const isAdmin = user?.role === "admin";

  const saveSession = (newToken, newUser) => {
    sessionStorage.setItem("auth_token", newToken);
    sessionStorage.setItem("auth_user", JSON.stringify(newUser));
    setToken(newToken);
    setUser(newUser);
  };

  const handleLogout = () => {
    sessionStorage.removeItem("auth_token");
    sessionStorage.removeItem("auth_user");
    setToken("");
    setUser(null);
    setCheckoutLogs([]);
  };

  const fetchProducts = async () => {
    try {
      const res = await fetch(`${API_URL}/products`);
      const data = await res.json();
      setProducts(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error("Erro ao buscar produtos:", err);
    } finally {
      setLoading(false);
    }
  };

  const fetchOrders = async () => {
    setLoadingOrders(true);
    try {
      const res = await fetch(`${API_URL}/orders`);
      const data = await res.json();
      setOrders(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error("Erro ao buscar histórico de compras:", err);
    } finally {
      setLoadingOrders(false);
    }
  };

  // Valida token salvo ao recarregar a aba
  useEffect(() => {
    fetchProducts();
    if (!token) return;
    fetch(`${API_URL}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => {
        if (!res.ok) throw new Error("Sessão inválida");
        return res.json();
      })
      .then((me) => {
        sessionStorage.setItem("auth_user", JSON.stringify(me));
        setUser(me);
      })
      .catch(() => handleLogout());
  }, []);

  const openHistory = () => {
    setIsHistoryOpen(true);
    fetchOrders();
  };

  const openAuthModal = (mode = "login") => {
    setAuthMode(mode);
    setAuthError("");
    setAuthForm({ name: "", email: "", password: "" });
    setIsAuthOpen(true);
  };

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError("");
    setSubmitting(true);
    try {
      const endpoint = authMode === "login" ? "/auth/login" : "/auth/register";
      const body =
        authMode === "login"
          ? { email: authForm.email, password: authForm.password }
          : { name: authForm.name, email: authForm.email, password: authForm.password };

      const res = await fetch(`${API_URL}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.detail || "Não foi possível autenticar.");
        return;
      }
      saveSession(data.token, data.user);
      setIsAuthOpen(false);
      setCheckoutLogs([]);
    } catch (err) {
      setAuthError(`Falha de conexão: ${err.message || "tente novamente"}`);
    } finally {
      setSubmitting(false);
    }
  };

  const categories = ["Todos", ...new Set(products.map((p) => p.category || "Geral"))];

  const filteredProducts = products.filter((p) => {
    const matchesSearch =
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      (p.description || "").toLowerCase().includes(search.toLowerCase());
    const matchesCat = selectedCategory === "Todos" || p.category === selectedCategory;
    return matchesSearch && matchesCat;
  });

  const addToCart = (product) => {
    setCart((prev) => {
      const existing = prev.find((item) => item.id === product.id);
      if (existing) {
        if (existing.quantity >= product.stock) return prev;
        return prev.map((item) =>
          item.id === product.id ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [...prev, { ...product, quantity: 1 }];
    });
    setCheckoutLogs([]);
    setIsCartOpen(true);
  };

  const updateCartQty = (id, delta) => {
    setCart((prev) =>
      prev
        .map((item) => (item.id === id ? { ...item, quantity: item.quantity + delta } : item))
        .filter((item) => item.quantity > 0)
    );
  };

  const setStockToOne = async (productId) => {
    try {
      const res = await fetch(`${API_URL}/products/${productId}/stock`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ stock: 1 }),
      });
      if (res.status === 401) {
        handleLogout();
        openAuthModal("login");
        return;
      }
      await fetchProducts();
    } catch (err) {
      console.error("Erro ao atualizar estoque:", err);
    }
  };

  const handleCreateProduct = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append("name", newForm.name);
      formData.append("description", newForm.description);
      formData.append("price", newForm.price);
      formData.append("stock", newForm.stock);
      formData.append("category", newForm.category);
      if (newForm.image) formData.append("image", newForm.image);

      const res = await fetch(`${API_URL}/products`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Falha ao cadastrar produto.");

      setNewForm({
        name: "",
        description: "",
        price: "",
        stock: "1",
        category: "Eletrônicos",
        image: null,
      });
      setIsNewProdOpen(false);
      await fetchProducts();
    } catch (err) {
      alert(err.message || "Erro de rede ao cadastrar produto.");
    } finally {
      setSubmitting(false);
    }
  };

  const openEditModal = (prod) => {
    setEditingProduct(prod);
    setEditForm({
      id: prod.id,
      name: prod.name,
      description: prod.description || "",
      price: String(prod.price),
      stock: String(prod.stock),
      category: prod.category || "Geral",
      image: null,
    });
  };

  const handleUpdateProduct = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append("name", editForm.name);
      formData.append("description", editForm.description);
      formData.append("price", editForm.price);
      formData.append("stock", editForm.stock);
      formData.append("category", editForm.category);
      if (editForm.image) formData.append("image", editForm.image);

      const res = await fetch(`${API_URL}/products/${editForm.id}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Falha ao atualizar produto.");

      setEditingProduct(null);
      await fetchProducts();
    } catch (err) {
      alert(err.message || "Erro de rede ao atualizar produto.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckout = async () => {
    if (!user || !token) {
      openAuthModal("login");
      return;
    }
    setSubmitting(true);
    setCheckoutLogs([]);
    try {
      const res = await fetch(`${API_URL}/checkout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          items: cart.map((i) => ({ product_id: i.id, quantity: i.quantity })),
        }),
      });
      const data = await res.json();
      if (res.status === 401) {
        handleLogout();
        setCheckoutLogs([{ ok: false, text: "Sessão expirada. Faça login novamente." }]);
        openAuthModal("login");
        return;
      }
      if (!res.ok) {
        setCheckoutLogs([
          {
            ok: false,
            text: `Compra recusada (${res.status}): ${data.detail}`,
          },
        ]);
      } else {
        setCheckoutLogs([
          {
            ok: true,
            text: `Pedido #${data.order_id} confirmado para ${data.buyer} (${formatBRL(
              data.total
            )}) — Worker PID ${data.worker_pid}`,
          },
        ]);
        setCart([]);
      }
      await fetchProducts();
    } catch (err) {
      setCheckoutLogs([
        {
          ok: false,
          text: `Falha de rede ao finalizar compra: ${err.message || "sem conexão com a API"}`,
        },
      ]);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConcurrentSimulation = async () => {
    if (cart.length === 0 || !token) return;
    setSubmitting(true);
    setCheckoutLogs([]);
    const buyers = ["Ana", "Bruno", "Carlos", "Diana", "Eduardo"];
    const itemsPayload = cart.map((i) => ({ product_id: i.id, quantity: i.quantity }));

    try {
      const promises = buyers.map(async (buyer) => {
        try {
          const res = await fetch(`${API_URL}/checkout`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ customer_name: buyer, items: itemsPayload }),
          });
          const data = await res.json();
          if (res.ok) {
            return {
              ok: true,
              text: `${buyer}: COMPRA APROVADA (Pedido #${data.order_id} | PID ${data.worker_pid})`,
            };
          }
          return {
            ok: false,
            text: `${buyer}: BLOQUEADO (${res.status}) — ${data.detail}`,
          };
        } catch (err) {
          return {
            ok: false,
            text: `${buyer}: FALHA DE REDE — ${err.message || "erro na requisição"}`,
          };
        }
      });

      const results = await Promise.all(promises);
      setCheckoutLogs(results);
      setCart([]);
      await fetchProducts();
    } finally {
      setSubmitting(false);
    }
  };

  const cartTotal = cart.reduce((acc, item) => acc + item.price * item.quantity, 0);
  const cartCount = cart.reduce((acc, item) => acc + item.quantity, 0);

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      <header className="sticky top-0 z-30 bg-[#975CFF] shadow-md">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="text-2xl font-extrabold tracking-tight text-white">
              Loja Projeto
            </span>
            <span className="hidden sm:inline-block text-xs font-semibold bg-slate-900 text-[#D4BFFF] px-2.5 py-1 rounded">
              Computação em Nuvem
            </span>
          </div>

          <input
            type="text"
            placeholder="Buscar ofertas, produtos e marcas..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="flex-1 min-w-[200px] max-w-lg bg-white rounded-lg px-4 py-2 text-sm shadow-inner focus:outline-none focus:ring-2 focus:ring-slate-900"
          />

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={openHistory}
              className="bg-white/15 hover:bg-white/25 text-white border border-white/30 text-sm font-medium px-3 py-2 rounded-lg transition cursor-pointer"
            >
              Histórico
            </button>

            {isAdmin && (
              <button
                onClick={() => setIsNewProdOpen(true)}
                className="bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium px-3 py-2 rounded-lg transition cursor-pointer"
              >
                + Novo Produto
              </button>
            )}

            <button
              onClick={() => setIsCartOpen(true)}
              className="relative bg-white hover:bg-slate-50 text-slate-900 font-semibold text-sm px-3.5 py-2 rounded-lg shadow transition cursor-pointer"
            >
              Carrinho
              {cartCount > 0 && (
                <span className="ml-2 bg-red-600 text-white text-xs px-2 py-0.5 rounded-full">
                  {cartCount}
                </span>
              )}
            </button>

            {user ? (
              <div className="flex items-center gap-2 bg-slate-900/90 text-white px-3 py-1.5 rounded-lg text-xs">
                <div className="leading-tight">
                  <p className="font-semibold max-w-[120px] truncate">{user.name}</p>
                  <p className="text-[10px] text-[#D4BFFF] uppercase tracking-wide">
                    {isAdmin ? "Admin" : "Cliente"}
                  </p>
                </div>
                <button
                  onClick={handleLogout}
                  className="ml-1 text-rose-300 hover:text-rose-200 font-semibold cursor-pointer"
                >
                  Sair
                </button>
              </div>
            ) : (
              <button
                onClick={() => openAuthModal("login")}
                className="bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold px-3.5 py-2 rounded-lg transition cursor-pointer"
              >
                Entrar / Cadastrar
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-6">
        <div className="flex gap-2 overflow-x-auto pb-4">
          {categories.map((cat) => (
            <button
              key={cat}
              onClick={() => setSelectedCategory(cat)}
              className={`px-4 py-1.5 rounded-full text-sm font-medium transition cursor-pointer ${
                selectedCategory === cat
                  ? "bg-[#975CFF] text-white shadow-sm"
                  : "bg-white text-slate-700 hover:bg-slate-200"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {loading ? (
          <p className="text-center py-16 text-slate-500">Carregando catálogo...</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {filteredProducts.map((prod) => (
              <div
                key={prod.id}
                className="bg-white rounded-xl shadow-sm hover:shadow-md transition overflow-hidden flex flex-col border border-slate-200"
              >
                <div className="relative h-48 bg-slate-100">
                  <img
                    src={prod.image_url}
                    alt={prod.name}
                    className="w-full h-full object-cover"
                  />
                  <span className="absolute top-2 left-2 bg-slate-900/80 text-white text-xs px-2.5 py-1 rounded">
                    {prod.category}
                  </span>
                  {prod.stock === 1 && (
                    <span className="absolute top-2 right-2 bg-[#975CFF] text-white font-bold text-xs px-2.5 py-1 rounded">
                      Última unidade!
                    </span>
                  )}
                  {prod.stock === 0 && (
                    <span className="absolute top-2 right-2 bg-red-600 text-white font-bold text-xs px-2.5 py-1 rounded">
                      Esgotado
                    </span>
                  )}
                </div>

                <div className="p-4 flex-1 flex flex-col justify-between">
                  <div>
                    <h3 className="font-semibold text-base line-clamp-2">{prod.name}</h3>
                    <p className="text-xs text-slate-500 mt-1 line-clamp-2">{prod.description}</p>
                  </div>

                  <div className="mt-4">
                    <div className="flex items-baseline justify-between">
                      <span className="text-xl font-extrabold text-emerald-700">
                        {formatBRL(prod.price)}
                      </span>
                      <span className="text-xs text-slate-500">Estoque: {prod.stock}</span>
                    </div>

                    <div className="mt-3 flex gap-2">
                      <button
                        disabled={prod.stock === 0}
                        onClick={() => addToCart(prod)}
                        className="flex-1 bg-[#975CFF] hover:bg-[#8242F5] disabled:bg-slate-300 disabled:text-slate-500 text-white font-semibold text-sm py-2 rounded-lg transition cursor-pointer disabled:cursor-not-allowed"
                      >
                        {prod.stock === 0 ? "Sem Estoque" : "Comprar"}
                      </button>

                      {isAdmin && (
                        <>
                          <button
                            title="Editar produto"
                            onClick={() => openEditModal(prod)}
                            className="px-2.5 py-2 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg cursor-pointer"
                          >
                            Editar
                          </button>
                          {SHOW_DEMO_CONTROLS && (
                            <button
                              title="Definir estoque = 1 para testar concorrência"
                              onClick={() => setStockToOne(prod.id)}
                              className="px-2 py-2 text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg border border-slate-300 cursor-pointer"
                            >
                              1 un.
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Drawer do Carrinho */}
      {isCartOpen && (
        <div className="fixed inset-0 z-40 bg-black/50 flex justify-end">
          <div className="bg-white w-full max-w-md h-full p-6 flex flex-col justify-between overflow-y-auto">
            <div>
              <div className="flex items-center justify-between border-b pb-4">
                <h2 className="text-lg font-bold">Seu Carrinho</h2>
                <button
                  onClick={() => setIsCartOpen(false)}
                  className="text-slate-500 hover:text-slate-900 font-bold cursor-pointer"
                >
                  Fechar ✕
                </button>
              </div>

              {cart.length === 0 ? (
                <p className="text-sm text-slate-500 py-8 text-center">Seu carrinho está vazio.</p>
              ) : (
                <div className="divide-y my-4">
                  {cart.map((item) => (
                    <div key={item.id} className="py-3 flex items-center justify-between gap-3">
                      <div>
                        <p className="font-medium text-sm">{item.name}</p>
                        <p className="text-xs text-slate-500">
                          {formatBRL(item.price)} (disp: {item.stock})
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => updateCartQty(item.id, -1)}
                          className="w-7 h-7 rounded bg-slate-200 font-bold cursor-pointer"
                        >
                          -
                        </button>
                        <span className="text-sm font-semibold w-5 text-center">
                          {item.quantity}
                        </span>
                        <button
                          onClick={() =>
                            item.quantity < item.stock && updateCartQty(item.id, 1)
                          }
                          className="w-7 h-7 rounded bg-slate-200 font-bold cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {checkoutLogs.length > 0 && (
                <div className="mt-4 p-3 rounded-lg bg-slate-900 text-xs space-y-1.5">
                  <p className="font-bold text-[#C9A8FF]">Resultado das Transações no RDS:</p>
                  {checkoutLogs.map((log, idx) => (
                    <p key={idx} className={log.ok ? "text-emerald-400" : "text-rose-400"}>
                      {log.ok ? "✓ " : "✕ "}
                      {log.text}
                    </p>
                  ))}
                </div>
              )}
            </div>

            {cart.length > 0 && (
              <div className="border-t pt-4 space-y-3">
                <div className="flex justify-between font-bold text-lg">
                  <span>Total:</span>
                  <span>{formatBRL(cartTotal)}</span>
                </div>

                {user ? (
                  <>
                    <p className="text-xs text-slate-600 bg-slate-100 rounded-lg px-3 py-2">
                      Comprando como: <strong className="text-slate-900">{user.name}</strong> (
                      {user.email})
                    </p>

                    <button
                      disabled={submitting}
                      onClick={handleCheckout}
                      className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 rounded-lg transition cursor-pointer"
                    >
                      {submitting ? "Processando..." : "Finalizar Compra"}
                    </button>

                    {isAdmin && SHOW_DEMO_CONTROLS && (
                      <button
                        disabled={submitting}
                        onClick={handleConcurrentSimulation}
                        className="w-full bg-slate-900 hover:bg-slate-800 text-[#D4BFFF] text-xs font-semibold py-2.5 rounded-lg transition cursor-pointer"
                      >
                        Simular 5 Compras Simultâneas (Teste Concorrência)
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    onClick={() => openAuthModal("login")}
                    className="w-full bg-[#975CFF] hover:bg-[#8242F5] text-white font-bold py-2.5 rounded-lg transition cursor-pointer"
                  >
                    Fazer Login / Cadastrar para Comprar
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Drawer do Histórico de Transações */}
      {isHistoryOpen && (
        <div className="fixed inset-0 z-40 bg-black/50 flex justify-end">
          <div className="bg-white w-full max-w-lg h-full p-6 flex flex-col overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-4">
              <div>
                <h2 className="text-lg font-bold">Histórico de Transações</h2>
                <p className="text-xs text-slate-500">Pedidos confirmados no banco de dados</p>
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={fetchOrders}
                  className="text-xs font-semibold text-[#975CFF] hover:underline cursor-pointer"
                >
                  Atualizar
                </button>
                <button
                  onClick={() => setIsHistoryOpen(false)}
                  className="text-slate-500 hover:text-slate-900 font-bold cursor-pointer"
                >
                  Fechar ✕
                </button>
              </div>
            </div>

            {loadingOrders ? (
              <p className="text-sm text-slate-500 py-10 text-center">Carregando transações...</p>
            ) : orders.length === 0 ? (
              <p className="text-sm text-slate-500 py-10 text-center">
                Nenhuma compra registrada até o momento.
              </p>
            ) : (
              <div className="space-y-4 my-4">
                {orders.map((order) => (
                  <div
                    key={order.id}
                    className="border border-slate-200 rounded-xl p-4 bg-slate-50 space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold bg-[#975CFF]/15 text-[#7A35F0] px-2.5 py-0.5 rounded-full">
                        Pedido #{order.id}
                      </span>
                      <span className="text-xs text-slate-500">
                        {formatDateTime(order.created_at)}
                      </span>
                    </div>

                    <p className="text-sm">
                      <span className="text-slate-500">Comprador: </span>
                      <span className="font-semibold text-slate-900">{order.customer_name}</span>
                    </p>

                    <div className="border-t border-slate-200 pt-2 space-y-1">
                      {order.items.map((item, idx) => (
                        <div
                          key={`${order.id}-${item.product_id}-${idx}`}
                          className="flex justify-between text-xs text-slate-700"
                        >
                          <span>
                            {item.quantity}x {item.product_name}
                          </span>
                          <span>{formatBRL(item.unit_price * item.quantity)}</span>
                        </div>
                      ))}
                    </div>

                    <div className="border-t border-slate-200 pt-2 flex justify-between items-center">
                      <span className="text-xs font-medium text-slate-500">Total pago</span>
                      <span className="text-sm font-extrabold text-emerald-700">
                        {formatBRL(order.total)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal de Login / Cadastro */}
      {isAuthOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="flex justify-between items-center">
              <h2 className="text-lg font-bold">
                {authMode === "login" ? "Entrar na Loja" : "Criar Conta"}
              </h2>
              <button
                type="button"
                onClick={() => setIsAuthOpen(false)}
                className="text-slate-500 hover:text-slate-900 font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="grid grid-cols-2 bg-slate-100 p-1 rounded-lg text-sm font-semibold">
              <button
                type="button"
                onClick={() => {
                  setAuthMode("login");
                  setAuthError("");
                }}
                className={`py-1.5 rounded-md transition cursor-pointer ${
                  authMode === "login" ? "bg-[#975CFF] text-white" : "text-slate-600"
                }`}
              >
                Entrar
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode("register");
                  setAuthError("");
                }}
                className={`py-1.5 rounded-md transition cursor-pointer ${
                  authMode === "register" ? "bg-[#975CFF] text-white" : "text-slate-600"
                }`}
              >
                Cadastrar
              </button>
            </div>

            <form onSubmit={handleAuthSubmit} className="space-y-3">
              {authMode === "register" && (
                <input
                  required
                  placeholder="Nome completo"
                  value={authForm.name}
                  onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                  className="w-full border rounded-lg px-3 py-2 text-sm"
                />
              )}

              <input
                required
                type="email"
                placeholder="E-mail"
                value={authForm.email}
                onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
                className="w-full border rounded-lg px-3 py-2 text-sm"
              />

              <input
                required
                type="password"
                minLength={4}
                placeholder="Senha"
                value={authForm.password}
                onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                className="w-full border rounded-lg px-3 py-2 text-sm"
              />

              {authError && (
                <p className="text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                  {authError}
                </p>
              )}

              <button
                disabled={submitting}
                type="submit"
                className="w-full bg-[#975CFF] hover:bg-[#8242F5] text-white font-bold py-2.5 rounded-lg transition cursor-pointer"
              >
                {submitting
                  ? "Aguarde..."
                  : authMode === "login"
                  ? "Entrar"
                  : "Criar Conta e Entrar"}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Modal de Novo Produto (Admin) */}
      {isNewProdOpen && isAdmin && (
        <div className="fixed inset-0 z-40 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateProduct}
            className="bg-white rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl"
          >
            <div className="flex justify-between items-center">
              <h2 className="text-lg font-bold">Cadastrar Produto</h2>
              <button
                type="button"
                onClick={() => setIsNewProdOpen(false)}
                className="text-slate-500 font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <input
              required
              placeholder="Nome do produto"
              value={newForm.name}
              onChange={(e) => setNewForm({ ...newForm, name: e.target.value })}
              className="w-full border rounded-lg px-3 py-2 text-sm"
            />
            <textarea
              placeholder="Descrição curta"
              value={newForm.description}
              onChange={(e) => setNewForm({ ...newForm, description: e.target.value })}
              className="w-full border rounded-lg px-3 py-2 text-sm"
            />
            <div className="grid grid-cols-2 gap-3">
              <input
                required
                type="number"
                step="0.01"
                min="0"
                placeholder="Preço (R$)"
                value={newForm.price}
                onChange={(e) => setNewForm({ ...newForm, price: e.target.value })}
                className="border rounded-lg px-3 py-2 text-sm"
              />
              <input
                required
                type="number"
                min="0"
                placeholder="Estoque inicial"
                value={newForm.stock}
                onChange={(e) => setNewForm({ ...newForm, stock: e.target.value })}
                className="border rounded-lg px-3 py-2 text-sm"
              />
            </div>
            <input
              placeholder="Categoria (ex: Áudio, Casa, Esportes)"
              value={newForm.category}
              onChange={(e) => setNewForm({ ...newForm, category: e.target.value })}
              className="w-full border rounded-lg px-3 py-2 text-sm"
            />
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Imagem do Produto (enviada ao Amazon S3):
              </label>
              <input
                type="file"
                accept="image/*"
                onChange={(e) => setNewForm({ ...newForm, image: e.target.files[0] })}
                className="w-full text-xs"
              />
            </div>

            <button
              disabled={submitting}
              type="submit"
              className="w-full bg-[#975CFF] hover:bg-[#8242F5] text-white font-bold py-2.5 rounded-lg transition cursor-pointer"
            >
              {submitting ? "Enviando..." : "Salvar Produto"}
            </button>
          </form>
        </div>
      )}

      {/* Modal de Editar Produto (Admin) */}
      {editingProduct && isAdmin && (
        <div className="fixed inset-0 z-40 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleUpdateProduct}
            className="bg-white rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl"
          >
            <div className="flex justify-between items-center">
              <h2 className="text-lg font-bold">Editar Produto #{editingProduct.id}</h2>
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                className="text-slate-500 font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <input
              required
              placeholder="Nome do produto"
              value={editForm.name}
              onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
              className="w-full border rounded-lg px-3 py-2 text-sm"
            />
            <textarea
              placeholder="Descrição curta"
              value={editForm.description}
              onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
              className="w-full border rounded-lg px-3 py-2 text-sm"
            />
            <div className="grid grid-cols-2 gap-3">
              <input
                required
                type="number"
                step="0.01"
                min="0"
                placeholder="Preço (R$)"
                value={editForm.price}
                onChange={(e) => setEditForm({ ...editForm, price: e.target.value })}
                className="border rounded-lg px-3 py-2 text-sm"
              />
              <input
                required
                type="number"
                min="0"
                placeholder="Estoque"
                value={editForm.stock}
                onChange={(e) => setEditForm({ ...editForm, stock: e.target.value })}
                className="border rounded-lg px-3 py-2 text-sm"
              />
            </div>
            <input
              placeholder="Categoria"
              value={editForm.category}
              onChange={(e) => setEditForm({ ...editForm, category: e.target.value })}
              className="w-full border rounded-lg px-3 py-2 text-sm"
            />
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Trocar imagem (opcional):
              </label>
              <input
                type="file"
                accept="image/*"
                onChange={(e) => setEditForm({ ...editForm, image: e.target.files[0] })}
                className="w-full text-xs"
              />
            </div>

            <button
              disabled={submitting}
              type="submit"
              className="w-full bg-[#975CFF] hover:bg-[#8242F5] text-white font-bold py-2.5 rounded-lg transition cursor-pointer"
            >
              {submitting ? "Salvando..." : "Salvar Alterações"}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
