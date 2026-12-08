-- ============================================================================
-- ACESSO PELO CADASTRO DE COLABORADORES
--
-- Antes, quem entrava era decidido só pela tabela `allowed_users`, mantida à
-- mão. Quem saía do time continuava com acesso até alguém lembrar de apagar
-- (caso Cainã), e liberar o Health Score para o time exigia um INSERT por
-- pessoa.
--
-- Agora o cadastro de colaboradores (Produtividade → Configurações) também
-- decide, do mesmo jeito que a baixa de um cliente o tira do Health Score
-- sem apagar o histórico:
--
--   * Colaborador ATIVO com e-mail @v4company.com no cadastro → entra e VÊ o
--     Health Score. Não recebe nada da Produtividade: nem custos, nem
--     salários, nem apontamentos.
--   * `allowed_users` continua valendo para acesso completo e edição
--     (você, Lara, Anderson).
--   * Deu data de saída no cadastro → perde o acesso sozinho, inclusive quem
--     está em `allowed_users`. O master nunca é bloqueado.
--   * O histórico do Health Score não é apagado: as avaliações e o registro
--     de quem alterou o quê continuam lá.
--
-- Editar o Health Score passa a ser exigido pelo banco, não só pela tela.
--
-- ORDEM: faça o deploy do código primeiro, depois rode este script inteiro.
-- O código novo funciona sem o script (cai na regra antiga), então a ordem
-- inversa é que dá problema: o código antigo não sabe esconder a
-- Produtividade de quem só pode ver o Health Score.
-- ============================================================================

-- 1. Situação de uma pessoa no cadastro: 'active', 'departed' ou 'absent'.
--    Procura por e-mail e, para quem está em allowed_users sem e-mail no
--    cadastro, também pelo nome. Basta UMA identidade sem saída para contar
--    como ativa (mesma regra da fusão de colaboradores no app). Saída com
--    data de hoje ou anterior já conta como saída (mesma regra da tela).
CREATE OR REPLACE FUNCTION public.roster_status(p_email TEXT, p_nome TEXT DEFAULT NULL)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    WITH emp AS (
        SELECT e
        FROM app_state s,
             jsonb_array_elements(COALESCE(s.employees::jsonb, '[]'::jsonb)) AS e
        WHERE (p_email IS NOT NULL AND lower(e->>'email') = lower(p_email))
           OR (p_nome  IS NOT NULL AND lower(e->>'name')  = lower(p_nome))
    )
    SELECT CASE
        WHEN NOT EXISTS (SELECT 1 FROM emp) THEN 'absent'
        WHEN EXISTS (
            SELECT 1 FROM emp
            WHERE COALESCE(e->>'endDate', '') = ''
               OR (e->>'endDate')::date > current_date
        ) THEN 'active'
        ELSE 'departed'
    END;
$$;

-- 2. Acesso completo: está em allowed_users e não recebeu baixa no cadastro.
CREATE OR REPLACE FUNCTION public.is_allowed_user()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1 FROM allowed_users a
        WHERE a.email = lower(auth.jwt() ->> 'email')
          AND (a.is_master OR public.roster_status(a.email, a.nome) <> 'departed')
    );
$$;

-- 3. Pode VER o Health Score: acesso completo OU colaborador ativo no cadastro.
CREATE OR REPLACE FUNCTION public.is_health_viewer()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT public.is_allowed_user()
        OR (
            lower(auth.jwt() ->> 'email') LIKE '%@v4company.com'
            AND public.roster_status(lower(auth.jwt() ->> 'email')) = 'active'
        );
$$;

-- 4. Pode EDITAR o Health Score.
CREATE OR REPLACE FUNCTION public.can_edit_health()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT public.is_allowed_user() AND EXISTS (
        SELECT 1 FROM allowed_users a
        WHERE a.email = lower(auth.jwt() ->> 'email')
          AND (a.is_master OR a.can_edit_health_score)
    );
$$;

-- 5. O que o app pergunta no login.
CREATE OR REPLACE FUNCTION public.my_access()
RETURNS TABLE (role TEXT, is_master BOOLEAN, can_edit_health_score BOOLEAN, can_edit_productivity BOOLEAN)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        CASE
            WHEN public.is_allowed_user()  THEN 'full'
            WHEN public.is_health_viewer() THEN 'health_viewer'
            ELSE 'none'
        END,
        COALESCE(a.is_master, false)              AND public.is_allowed_user(),
        COALESCE(a.can_edit_health_score, false)  AND public.is_allowed_user(),
        COALESCE(a.can_edit_productivity, false)  AND public.is_allowed_user()
    FROM (SELECT 1) AS um
    LEFT JOIN allowed_users a ON a.email = lower(auth.jwt() ->> 'email');
$$;

-- 6. Clientes para o Health Score, sem expor o app_state. Só os campos que a
--    tela usa: nome, status, categoria, account e fee (para a receita em
--    risco). Nada de custos, repasse, implementação ou apontamentos.
CREATE OR REPLACE FUNCTION public.health_clients()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT CASE WHEN public.is_health_viewer() THEN (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'name',            c->>'name',
            'aliases',         COALESCE(c->'aliases', '[]'::jsonb),
            'isActive',        COALESCE((c->>'isActive')::boolean, false),
            'category',        c->>'category',
            'accountManager',  c->>'accountManager',
            'defaultFee',      COALESCE((c->>'defaultFee')::numeric, 0),
            'contractEndDate', c->>'contractEndDate'
        )), '[]'::jsonb)
        FROM app_state s,
             jsonb_array_elements(COALESCE(s.clients::jsonb, '[]'::jsonb)) AS c
    ) ELSE '[]'::jsonb END;
$$;

REVOKE ALL ON FUNCTION public.roster_status(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_health_viewer()        FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_edit_health()         FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.my_access()               FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.health_clients()          FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.roster_status(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_health_viewer()        TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_edit_health()         TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_access()               TO authenticated;
GRANT EXECUTE ON FUNCTION public.health_clients()          TO authenticated;

-- 7. Policies.
--    app_state: só acesso completo (agora respeitando a baixa no cadastro).
DROP POLICY IF EXISTS "Usuario autorizado" ON app_state;
CREATE POLICY "Usuario autorizado" ON app_state FOR ALL TO authenticated
    USING (public.is_allowed_user()) WITH CHECK (public.is_allowed_user());

--    health_inputs: todo o time vê; só quem pode editar grava.
DROP POLICY IF EXISTS "Usuario autorizado" ON health_inputs;
DROP POLICY IF EXISTS "Health: ver"     ON health_inputs;
DROP POLICY IF EXISTS "Health: inserir" ON health_inputs;
DROP POLICY IF EXISTS "Health: alterar" ON health_inputs;
DROP POLICY IF EXISTS "Health: apagar"  ON health_inputs;
CREATE POLICY "Health: ver"     ON health_inputs FOR SELECT TO authenticated USING (public.is_health_viewer());
CREATE POLICY "Health: inserir" ON health_inputs FOR INSERT TO authenticated WITH CHECK (public.can_edit_health());
CREATE POLICY "Health: alterar" ON health_inputs FOR UPDATE TO authenticated USING (public.can_edit_health()) WITH CHECK (public.can_edit_health());
CREATE POLICY "Health: apagar"  ON health_inputs FOR DELETE TO authenticated USING (public.can_edit_health());

--    health_score_history: todo o time vê; só quem edita registra. Ninguém
--    altera nem apaga o histórico pela API.
DROP POLICY IF EXISTS "Usuario autorizado" ON health_score_history;
DROP POLICY IF EXISTS "Historico: ver"       ON health_score_history;
DROP POLICY IF EXISTS "Historico: registrar" ON health_score_history;
CREATE POLICY "Historico: ver"       ON health_score_history FOR SELECT TO authenticated USING (public.is_health_viewer());
CREATE POLICY "Historico: registrar" ON health_score_history FOR INSERT TO authenticated WITH CHECK (public.can_edit_health());

-- 8. Cainã saiu do time. A regra do cadastro já o bloqueia se ele tiver data
--    de saída lá, mas a linha manual é removida para não depender disso.
DELETE FROM allowed_users WHERE email = 'caina.rossini@v4company.com';

NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- CONFERIR DEPOIS DE RODAR
--
-- Quem tem acesso pelo cadastro hoje (ativos com e-mail @v4company.com):
--
--   SELECT e->>'name' AS nome, e->>'email' AS email, e->>'endDate' AS saida
--   FROM app_state s, jsonb_array_elements(s.employees::jsonb) e
--   ORDER BY 1;
--
-- Quem aparecer sem e-mail não entra: preencha em Produtividade →
-- Configurações → Colaboradores, ou sincronize com o eKyte (o e-mail vem de
-- lá sozinho para quem ainda não tem).
-- ============================================================================
