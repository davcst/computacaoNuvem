import base64
import hashlib
import hmac
import json
import os
import secrets
import time
import uuid
from contextlib import asynccontextmanager
from typing import List, Optional

import boto3
import psycopg2
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from psycopg2.extras import RealDictCursor
from psycopg2.pool import PoolError, ThreadedConnectionPool
from pydantic import BaseModel, Field

DB_HOST = os.getenv("DB_HOST", "localhost")
DB_PORT = os.getenv("DB_PORT", "5432")
DB_NAME = os.getenv("DB_NAME", "lojadb")
DB_USER = os.getenv("DB_USER", "lojaadmin")
DB_PASS = os.getenv("DB_PASS", "SenhaDemo123")
S3_BUCKET = os.getenv("S3_BUCKET", "")
AWS_REGION = os.getenv("AWS_REGION", "us-east-1")

# Chave compartilhada entre os 4 workers do Gunicorn sem depender de memória local
AUTH_SECRET = (
    os.getenv("AUTH_SECRET")
    or hashlib.sha256(f"cloudstore-auth:{DB_PASS}".encode("utf-8")).hexdigest()
)
TOKEN_TTL_SECONDS = 60 * 60 * 12  # 12 horas

DEFAULT_ADMIN_EMAIL = os.getenv("ADMIN_EMAIL", "admin@loja.com")
DEFAULT_ADMIN_PASS = os.getenv("ADMIN_PASS", "admin123")

s3_client = boto3.client("s3", region_name=AWS_REGION)


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000
    ).hex()
    return f"{salt}${dk}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        salt, expected_dk = stored_hash.split("$", 1)
    except ValueError:
        return False
    dk = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000
    ).hex()
    return hmac.compare_digest(dk, expected_dk)


def create_access_token(user: dict) -> str:
    payload = {
        "uid": user["id"],
        "name": user["name"],
        "email": user["email"],
        "role": user["role"],
        "exp": int(time.time()) + TOKEN_TTL_SECONDS,
    }
    payload_bytes = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    payload_b64 = base64.urlsafe_b64encode(payload_bytes).decode("utf-8").rstrip("=")
    signature = hmac.new(
        AUTH_SECRET.encode("utf-8"), payload_b64.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return f"{payload_b64}.{signature}"


def decode_access_token(token: str) -> dict:
    try:
        payload_b64, sig = token.split(".", 1)
    except ValueError:
        raise HTTPException(status_code=401, detail="Token inválido.")

    expected_sig = hmac.new(
        AUTH_SECRET.encode("utf-8"), payload_b64.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(sig, expected_sig):
        raise HTTPException(status_code=401, detail="Assinatura do token inválida.")

    padded = payload_b64 + "=" * (-len(payload_b64) % 4)
    try:
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("utf-8")).decode("utf-8"))
    except Exception:
        raise HTTPException(status_code=401, detail="Token corrompido.")

    if payload.get("exp", 0) < int(time.time()):
        raise HTTPException(status_code=401, detail="Sessão expirada. Faça login novamente.")
    return payload


def get_current_user(authorization: Optional[str] = Header(default=None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Faça login para continuar.")
    token = authorization.split(" ", 1)[1].strip()
    return decode_access_token(token)


def require_admin(current_user: dict = Depends(get_current_user)) -> dict:
    if current_user.get("role") != "admin":
        raise HTTPException(
            status_code=403, detail="Ação permitida apenas para administradores."
        )
    return current_user


class SafeConnectionPool:
    """Wrapper thread-safe que aguarda conexão disponível em vez de falhar de imediato."""

    def __init__(self, minconn: int, maxconn: int, timeout: float = 5.0, **kwargs):
        self._pool = ThreadedConnectionPool(minconn=minconn, maxconn=maxconn, **kwargs)
        self._timeout = timeout

    def getconn(self, timeout: Optional[float] = None):
        limit = timeout if timeout is not None else self._timeout
        deadline = time.monotonic() + limit
        while True:
            try:
                return self._pool.getconn()
            except PoolError:
                if time.monotonic() >= deadline:
                    raise HTTPException(
                        status_code=503,
                        detail="Banco de dados ocupado no momento. Tente novamente em instantes.",
                    )
                time.sleep(0.05)

    def putconn(self, conn):
        if conn is not None:
            self._pool.putconn(conn)

    def closeall(self):
        self._pool.closeall()


db_pool: Optional[SafeConnectionPool] = None


def upload_image_to_s3(image: Optional[UploadFile]) -> Optional[str]:
    if not (image and image.filename and S3_BUCKET):
        return None
    ext = os.path.splitext(image.filename)[1].lower() or ".jpg"
    object_key = f"produtos/{uuid.uuid4().hex}{ext}"
    s3_client.upload_fileobj(
        image.file,
        S3_BUCKET,
        object_key,
        ExtraArgs={"ContentType": image.content_type or "image/jpeg"},
    )
    return f"https://{S3_BUCKET}.s3.{AWS_REGION}.amazonaws.com/{object_key}"


def init_db():
    conn = db_pool.getconn()
    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            cur.execute("SELECT pg_advisory_xact_lock(987654);")
            cur.execute("""
                CREATE TABLE IF NOT EXISTS users (
                    id SERIAL PRIMARY KEY,
                    name VARCHAR(120) NOT NULL,
                    email VARCHAR(160) UNIQUE NOT NULL,
                    password_hash TEXT NOT NULL,
                    role VARCHAR(20) NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE IF NOT EXISTS products (
                    id SERIAL PRIMARY KEY,
                    name VARCHAR(150) NOT NULL,
                    description TEXT,
                    price NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
                    stock INTEGER NOT NULL CHECK (stock >= 0),
                    image_url TEXT,
                    category VARCHAR(60) DEFAULT 'Geral'
                );

                CREATE TABLE IF NOT EXISTS orders (
                    id SERIAL PRIMARY KEY,
                    user_id INTEGER REFERENCES users(id),
                    customer_name VARCHAR(120) NOT NULL,
                    total NUMERIC(10, 2) NOT NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );

                ALTER TABLE orders
                ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id);

                CREATE TABLE IF NOT EXISTS order_items (
                    id SERIAL PRIMARY KEY,
                    order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
                    product_id INTEGER REFERENCES products(id),
                    quantity INTEGER NOT NULL CHECK (quantity > 0),
                    unit_price NUMERIC(10, 2) NOT NULL
                );
            """)

            # Garante o usuário administrador padrão
            cur.execute(
                """
                INSERT INTO users (name, email, password_hash, role)
                VALUES (%s, %s, %s, 'admin')
                ON CONFLICT (email) DO NOTHING;
                """,
                ("Administrador", DEFAULT_ADMIN_EMAIL.lower(), hash_password(DEFAULT_ADMIN_PASS)),
            )

            cur.execute("SELECT COUNT(*) FROM products;")
            if cur.fetchone()[0] == 0:
                cur.execute("""
                    INSERT INTO products (name, description, price, stock, image_url, category)
                    VALUES
                    ('Headset Gamer', 'Headset Gamer Bluetooth', 349.90, 1,
                     'https://images.unsplash.com/photo-1618366712010-f4ae9c647dcb?w=600', 'Áudio'),
                    ('Teclado Mecânico', 'Teclado Mecânico RGB', 289.00, 5,
                     'https://images.unsplash.com/photo-1595225476474-87563907a212?w=600', 'Periféricos'),
                    ('Monitor 24"', 'Monitor IPS 24 Polegadas', 899.90, 2,
                     'https://images.unsplash.com/photo-1527443224154-c4a3942d3acf?w=600', 'Monitores'),
                    ('SSD NVMe 1TB', 'SSD NVMe 1TB PCIe', 459.90, 1,
                     'https://images.unsplash.com/photo-1597872200969-2b65d56bd16b?w=600', 'Hardware'),
                    ('Cafeteira Elétrica', 'Cafeteira Elétrica Programável', 219.90, 4,
                     'https://images.unsplash.com/photo-1517668808822-9ebb02f2a0e6?w=600', 'Casa'),
                    ('Tênis Esportivo', 'Tênis Leve para Corrida', 319.90, 3,
                     'https://images.unsplash.com/photo-1542291026-7eec264c27ff?w=600', 'Esportes'),
                    ('Mochila Executiva', 'Mochila Impermeável para Notebook', 179.90, 1,
                     'https://images.unsplash.com/photo-1553062407-98eeb64c6a62?w=600', 'Acessórios');
                """)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        db_pool.putconn(conn)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global db_pool
    db_pool = SafeConnectionPool(
        minconn=1,
        maxconn=4,
        timeout=5.0,
        host=DB_HOST,
        port=DB_PORT,
        dbname=DB_NAME,
        user=DB_USER,
        password=DB_PASS,
        sslmode="require",
    )
    init_db()
    yield
    if db_pool:
        db_pool.closeall()


app = FastAPI(title="Loja Projeto - Computação em Nuvem", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class RegisterRequest(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    email: str = Field(min_length=5, max_length=160)
    password: str = Field(min_length=4, max_length=100)


class LoginRequest(BaseModel):
    email: str = Field(min_length=5, max_length=160)
    password: str = Field(min_length=1, max_length=100)


class CartItem(BaseModel):
    product_id: int
    quantity: int = Field(gt=0)


class CheckoutRequest(BaseModel):
    customer_name: Optional[str] = Field(default=None, max_length=120)
    items: List[CartItem]


class StockUpdate(BaseModel):
    stock: int = Field(ge=0)


@app.get("/api/health")
def health_check():
    return {"status": "ok", "worker_pid": os.getpid()}


@app.post("/api/auth/register", status_code=201)
def register(payload: RegisterRequest):
    email = payload.email.strip().lower()
    name = payload.name.strip()
    if "@" not in email or "." not in email:
        raise HTTPException(status_code=400, detail="Informe um e-mail válido.")

    conn = db_pool.getconn()
    try:
        conn.autocommit = False
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO users (name, email, password_hash, role)
                VALUES (%s, %s, %s, 'customer')
                RETURNING id, name, email, role;
                """,
                (name, email, hash_password(payload.password)),
            )
            user = cur.fetchone()
        conn.commit()
        token = create_access_token(user)
        return {"token": token, "user": user}
    except psycopg2.IntegrityError:
        conn.rollback()
        raise HTTPException(status_code=409, detail="Este e-mail já está cadastrado.")
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        db_pool.putconn(conn)


@app.post("/api/auth/login")
def login(payload: LoginRequest):
    email = payload.email.strip().lower()
    conn = db_pool.getconn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT id, name, email, password_hash, role FROM users WHERE email = %s;",
                (email,),
            )
            user = cur.fetchone()
            if not user or not verify_password(payload.password, user["password_hash"]):
                raise HTTPException(status_code=401, detail="E-mail ou senha incorretos.")

            safe_user = {
                "id": user["id"],
                "name": user["name"],
                "email": user["email"],
                "role": user["role"],
            }
            token = create_access_token(safe_user)
            return {"token": token, "user": safe_user}
    finally:
        db_pool.putconn(conn)


@app.get("/api/auth/me")
def get_me(current_user: dict = Depends(get_current_user)):
    return {
        "id": current_user["uid"],
        "name": current_user["name"],
        "email": current_user["email"],
        "role": current_user["role"],
    }


@app.get("/api/products")
def list_products():
    conn = db_pool.getconn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("""
                SELECT id, name, description, price::FLOAT AS price, stock, image_url, category
                FROM products
                ORDER BY id ASC;
            """)
            return cur.fetchall()
    finally:
        db_pool.putconn(conn)


@app.get("/api/orders")
def list_orders():
    conn = db_pool.getconn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("""
                SELECT
                    o.id,
                    o.customer_name,
                    o.total::FLOAT AS total,
                    TO_CHAR(o.created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
                    COALESCE(
                        json_agg(
                            json_build_object(
                                'product_id', oi.product_id,
                                'product_name', COALESCE(p.name, 'Produto removido'),
                                'quantity', oi.quantity,
                                'unit_price', oi.unit_price::FLOAT
                            )
                            ORDER BY oi.id
                        ) FILTER (WHERE oi.id IS NOT NULL),
                        '[]'::json
                    ) AS items
                FROM orders o
                LEFT JOIN order_items oi ON oi.order_id = o.id
                LEFT JOIN products p ON p.id = oi.product_id
                GROUP BY o.id
                ORDER BY o.id DESC;
            """)
            return cur.fetchall()
    finally:
        db_pool.putconn(conn)


@app.post("/api/products", status_code=201)
def create_product(
    name: str = Form(...),
    description: str = Form(""),
    price: float = Form(...),
    stock: int = Form(...),
    category: str = Form("Geral"),
    image: Optional[UploadFile] = File(None),
    _admin: dict = Depends(require_admin),
):
    if price < 0 or stock < 0:
        raise HTTPException(status_code=400, detail="Preço e estoque não podem ser negativos.")

    image_url = (
        upload_image_to_s3(image)
        or "https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=600"
    )

    conn = db_pool.getconn()
    try:
        conn.autocommit = False
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO products (name, description, price, stock, image_url, category)
                VALUES (%s, %s, %s, %s, %s, %s)
                RETURNING id, name, description, price::FLOAT AS price, stock, image_url, category;
                """,
                (name.strip(), description.strip(), price, stock, image_url, category.strip() or "Geral"),
            )
            product = cur.fetchone()
        conn.commit()
        return product
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        db_pool.putconn(conn)


@app.put("/api/products/{product_id}")
def update_product(
    product_id: int,
    name: str = Form(...),
    description: str = Form(""),
    price: float = Form(...),
    stock: int = Form(...),
    category: str = Form("Geral"),
    image: Optional[UploadFile] = File(None),
    _admin: dict = Depends(require_admin),
):
    if price < 0 or stock < 0:
        raise HTTPException(status_code=400, detail="Preço e estoque não podem ser negativos.")

    new_image_url = upload_image_to_s3(image)

    conn = db_pool.getconn()
    try:
        conn.autocommit = False
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            if new_image_url:
                cur.execute(
                    """
                    UPDATE products
                    SET name = %s, description = %s, price = %s, stock = %s, category = %s, image_url = %s
                    WHERE id = %s
                    RETURNING id, name, description, price::FLOAT AS price, stock, image_url, category;
                    """,
                    (name.strip(), description.strip(), price, stock, category.strip() or "Geral", new_image_url, product_id),
                )
            else:
                cur.execute(
                    """
                    UPDATE products
                    SET name = %s, description = %s, price = %s, stock = %s, category = %s
                    WHERE id = %s
                    RETURNING id, name, description, price::FLOAT AS price, stock, image_url, category;
                    """,
                    (name.strip(), description.strip(), price, stock, category.strip() or "Geral", product_id),
                )
            updated = cur.fetchone()
            if not updated:
                conn.rollback()
                raise HTTPException(status_code=404, detail="Produto não encontrado.")
        conn.commit()
        return updated
    except HTTPException:
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        db_pool.putconn(conn)


@app.patch("/api/products/{product_id}/stock")
def update_stock(
    product_id: int,
    payload: StockUpdate,
    _admin: dict = Depends(require_admin),
):
    conn = db_pool.getconn()
    try:
        conn.autocommit = False
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                UPDATE products SET stock = %s WHERE id = %s
                RETURNING id, name, stock;
                """,
                (payload.stock, product_id),
            )
            updated = cur.fetchone()
            if not updated:
                conn.rollback()
                raise HTTPException(status_code=404, detail="Produto não encontrado.")
        conn.commit()
        return updated
    finally:
        db_pool.putconn(conn)


@app.post("/api/checkout")
def checkout(
    payload: CheckoutRequest,
    current_user: dict = Depends(get_current_user),
):
    if not payload.items:
        raise HTTPException(status_code=400, detail="O carrinho está vazio.")

    # Usuário comum compra sempre com o próprio nome; admin pode simular compradores diferentes
    buyer_name = current_user["name"]
    if current_user.get("role") == "admin" and payload.customer_name and payload.customer_name.strip():
        buyer_name = payload.customer_name.strip()

    merged = {}
    for item in payload.items:
        merged[item.product_id] = merged.get(item.product_id, 0) + item.quantity
    sorted_items = sorted(merged.items(), key=lambda x: x[0])

    conn = db_pool.getconn()
    try:
        conn.autocommit = False
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            total = 0.0
            locked_products = []

            for product_id, qty in sorted_items:
                cur.execute(
                    "SELECT id, name, price::FLOAT AS price, stock FROM products WHERE id = %s FOR UPDATE;",
                    (product_id,),
                )
                prod = cur.fetchone()
                if not prod:
                    conn.rollback()
                    raise HTTPException(status_code=404, detail=f"Produto ID {product_id} não existe.")

                if prod["stock"] < qty:
                    conn.rollback()
                    raise HTTPException(
                        status_code=409,
                        detail=f"Estoque insuficiente para '{prod['name']}'. Restam apenas {prod['stock']} un.",
                    )

                total += prod["price"] * qty
                locked_products.append((prod, qty))

            for prod, qty in locked_products:
                cur.execute(
                    "UPDATE products SET stock = stock - %s WHERE id = %s;",
                    (qty, prod["id"]),
                )

            cur.execute(
                "INSERT INTO orders (user_id, customer_name, total) VALUES (%s, %s, %s) RETURNING id, created_at;",
                (current_user["uid"], buyer_name, total),
            )
            order_row = cur.fetchone()

            for prod, qty in locked_products:
                cur.execute(
                    """
                    INSERT INTO order_items (order_id, product_id, quantity, unit_price)
                    VALUES (%s, %s, %s, %s);
                    """,
                    (order_row["id"], prod["id"], qty, prod["price"]),
                )

        conn.commit()
        return {
            "message": "Compra realizada com sucesso!",
            "order_id": order_row["id"],
            "buyer": buyer_name,
            "total": round(total, 2),
            "worker_pid": os.getpid(),
        }
    except HTTPException:
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=f"Erro interno na transação: {str(e)}")
    finally:
        db_pool.putconn(conn)
