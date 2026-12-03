# Guia de Implantação na AWS Academy — Loja Projeto (Computação em Nuvem)
 
## Passo 1: Baixar o repositório e gerar o arquivo `lojanuvem.zip`
 
1. Acesse o repositório do projeto em `github.com/davcst/computacaoNuvem`, baixe e extraia o arquivo.
2. Dentro da pasta extraída, localize apenas a pasta `lojanuvem` (ignore o arquivo `README.md` e o PDF de apresentação).
3. Abra `lojanuvem/frontend/` e apague a pasta `node_modules` e o arquivo `package-lock.json`, caso existam.
4. Volte um nível, clique com o botão direito na pasta `lojanuvem` e compacte-a em formato `.zip` com o nome `lojanuvem.zip`.
 
Estrutura esperada dentro do `lojanuvem.zip`:
 
```text
lojanuvem/
├── backend/
│   └── main.py
└── frontend/
    ├── index.html
    ├── package.json
    ├── vite.config.js
    └── src/
        ├── App.jsx
        ├── index.css
        └── main.jsx
```
 
---
 
## Passo 2: Iniciar o Lab, criar o bucket S3 e enviar o `lojanuvem.zip`
 
1. Inicie o laboratório.
2. Após inicializado, pesquise por "S3" na barra superior e clique em **Criar bucket**.
3. Preencha apenas o campo **Nome do bucket** com um nome único globalmente, usando apenas letras minúsculas, números e hífens (exemplo: `lojanuvem-codigo-2026`).
4. Mantenha todas as demais configurações no padrão:
   - Tipo de bucket: Propósito geral
   - Propriedade de objeto: ACLs desabilitadas (recomendado)
   - Acesso público: Bloquear todo o acesso público (marcado)
   - Versionamento de bucket: Desativar
   - Criptografia padrão: SSE-S3
   - Classe de armazenamento: Standard
5. Clique em **Criar bucket**.
6. Clique no nome do bucket criado, clique em **Carregar (Upload)**, selecione o arquivo `lojanuvem.zip` e confirme clicando em **Carregar** até aparecer o status "Êxito".
7. Anote o nome exato do bucket criado para utilizar no Passo 5.
 
---
 
## Passo 3: Criar toda a infraestrutura pelo AWS CloudFormation
 
1. Na barra de pesquisa da AWS, abra o serviço **CloudFormation**.
2. Clique em **Criar pilha (Create stack)** > **Com novos recursos (padrão)**.
3. Em **Especificar modelo**, selecione **Fazer upload de um arquivo de modelo**, envie o arquivo `cloudformation-loja.yaml` (já com o ajuste `nodejs22 nodejs22-npm`) e clique em **Próximo**.
4. Preencha os campos de configuração:
   - **Nome da pilha:** `cloudstore-stack`
   - **DBPassword:** senha com apenas letras e números, mínimo de 8 caracteres, sem símbolos como `$`, `%`, `@`, `/` ou espaços (exemplo: `LojaCloud2026`)
   - **InstanceProfileName:** `LabInstanceProfile` (manter padrão)
   - **KeyName:** `vockey`
5. Clique em **Próximo**, avance novamente em **Próximo** e finalize em **Enviar (Submit)**.
6. Acompanhe na aba **Eventos** até o status mudar para `CREATE_COMPLETE`.
7. Abra a aba **Saídas (Outputs)** da pilha e copie a URL exibida em `StoreUrl` (exemplo: `http://54.XX.XX.XX:8080`).
 
---
 
## Passo 4: Abrir o terminal da instância EC2 pelo navegador
 
1. Pesquise por "EC2" na barra superior e clique em **Instâncias** no menu esquerdo.
2. Marque a caixa da instância `CloudStore-Backend` e clique em **Conectar** no canto superior direito.
3. Na aba **Conexão de instância do EC2 (EC2 Instance Connect)**, mantenha o usuário `ec2-user` e clique em **Conectar**.
4. Confirme que está na máquina correta: o prompt deve exibir algo como `[ec2-user@ip-10-0-... ~]$`. Se aparecer apenas `~ $`, você abriu o CloudShell por engano.
5. Aguarde cerca de 1 a 2 minutos após o `CREATE_COMPLETE` para a instalação automática inicial finalizar e valide executando:
 
```bash
node -v && ls /opt/loja/venv/bin/gunicorn
```
 
   Se retornar erro de comando ou arquivo não encontrado, aguarde 30 segundos e execute novamente.
 
> **Plano B** (somente se `node -v` mostrar versão `v18.x.x`): caso tenha utilizado o arquivo `.yaml` sem o ajuste do Node 22, execute os comandos abaixo para instalar e ativar o Node 22 via `nvm`:
>
> ```bash
> curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
> export NVM_DIR="$HOME/.nvm"
> [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
> nvm install 22 && node -v
> ```
 
---
 
## Passo 5: Baixar o código do S3 e iniciar o Back-end na EC2
 
No terminal da EC2, substitua `NOME_DO_SEU_BUCKET` pelo nome exato do bucket criado no Passo 2 e execute:
 
```bash
mkdir -p ~/projeto
aws s3 cp s3://NOME_DO_SEU_BUCKET/lojanuvem.zip ~/projeto/
unzip -o ~/projeto/lojanuvem.zip -d ~/projeto/
find ~/projeto -maxdepth 3
```
 
Verifique na saída do comando `find` que o arquivo existe em `~/projeto/lojanuvem/backend/main.py` (caso tenha compactado sem a pasta pai `lojanuvem`, ajuste o caminho para `~/projeto/backend/main.py`).
 
Em seguida, copie o back-end para `/opt/loja/`, reinicie o serviço com 4 workers do Gunicorn e verifique o status:
 
```bash
sudo cp ~/projeto/lojanuvem/backend/main.py /opt/loja/main.py
sudo systemctl restart loja-backend
sudo systemctl status loja-backend --no-pager
```
 
O status deve aparecer como `active (running)` em verde, listando 5 processos gunicorn (1 mestre e 4 workers paralelos).
 
---
 
## Passo 6: Compilar o Front-end React e publicar no Nginx (porta 8080)
 
Ainda no terminal da EC2, configure a API relativa (`/api`), realize uma instalação limpa das dependências e publique a pasta `dist/` no Nginx:
 
```bash
cd ~/projeto/lojanuvem/frontend
cat << 'EOF' > .env.production
VITE_API_URL=/api
VITE_SHOW_DEMO_CONTROLS=true
EOF
rm -rf node_modules package-lock.json
npm install
npm run build
sudo rm -rf /usr/share/nginx/html/*
sudo cp -r dist/* /usr/share/nginx/html/
sudo chmod -R a+rX /usr/share/nginx/html
sudo systemctl reload nginx
```
 
> **Observação:** caso o `npm run build` apresente erro informando ausência do binário `@rolldown/binding-linux-x64-gnu`, execute:
>
> ```bash
> npm install @rolldown/binding-linux-x64-gnu --no-save
> npm run build
> ```
 
Por fim, teste a API localmente na porta 8080:
 
```bash
curl http://127.0.0.1:8080/api/health
```
 
O retorno esperado é um JSON no formato `{"status":"ok","worker_pid":...}`.
 
---
 
## Passo 7: Acessar a loja e validar as funcionalidades
 
1. Abra o navegador e acesse a URL anotada em `StoreUrl` no Passo 3 (exemplo: `http://54.XX.XX.XX:8080`). A porta 8080 garante funcionamento inclusive na rede da UFS.
   - **Importante:** digite explicitamente `http://` (não `https://`). Caso a aba normal tente redirecionar para HTTPS ou carregue cache antigo, pressione `Ctrl + Shift + R` ou abra em uma aba anônima.
2. Confirme que os 7 produtos iniciais carregaram corretamente do Amazon RDS.
3. **Teste do Administrador:**
   - Clique em **Entrar / Cadastrar** e faça login com o e-mail `admin@loja.com` e a senha `admin123`.
   - Teste o botão **+ Novo Produto** anexando uma imagem do computador para validar o upload automático ao bucket S3 de mídia (`MediaBucket`).
   - Teste o botão **Editar** em qualquer produto para atualizar nome, descrição, preço ou estoque no RDS.
4. **Teste de Concorrência (2 usuários simultâneos):**
   - Abra uma segunda aba na mesma URL (o login usa `sessionStorage`, mantendo sessões isoladas por aba).
   - Clique em **Entrar / Cadastrar** > **Cadastrar** para criar uma conta de cliente.
   - Adicione um produto com apenas 1 unidade em estoque ao carrinho nas duas abas e finalize a compra em sequência: a primeira será aprovada (HTTP 200 OK) e a segunda será bloqueada com erro HTTP 409 ("Estoque insuficiente").
5. Clique em **Histórico** no cabeçalho para conferir o registro da compra, comprador, itens e valor total salvos no Amazon RDS.
 
