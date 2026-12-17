const tutorials = [
  ['Primeiro acesso, TOTP e senha', [
    'Entre com o e-mail e a senha fornecidos pelo responsável.',
    'No primeiro acesso, abra seu autenticador, leia o QR Code e digite o código exibido nele. Guarde a recuperação do autenticador em local seguro.',
    'Para redefinir a senha, use Esqueci minha senha e abra o e-mail no mesmo navegador. Confirme o código do autenticador quando solicitado.',
  ]],
  ['Cadastrar aluno, publicar ficha e compartilhar convite', [
    'Em Acessos de alunos, cadastre o aluno pelo nome. Confira o cadastro escolhido quando houver pessoas com o mesmo nome.',
    'Em Gerenciar acesso existente, use Gerar ficha. Salve o treino e selecione Publicar e convidar. Também é possível publicar primeiro e gerar o convite depois.',
    'Defina o último dia do acompanhamento. Compartilhe ou copie o link e envie em particular. Se precisar reemitir, cancele o convite anterior no cadastro do aluno.',
    'Ao confirmar o e-mail ou entrar com uma conta já verificada, o aluno usa o convite uma vez e abre a ficha imediatamente. O prazo do convite é de até 72 horas.',
    'O cadastro aceita qualquer provedor de e-mail válido. Peça ao aluno uma senha de 8 a 12 caracteres e indique que ele deve digitar a mesma senha duas vezes. Para usar Google, a opção precisa estar configurada no servidor.',
  ]],
  ['Renovar, bloquear ou trocar navegador', [
    'Em Acessos de alunos, selecione o aluno pelo nome e clique em Consultar.',
    'Selecione Renovar validade ou Bloquear. A renovação mantém o link individual.',
    'No novo navegador, o aluno entra na própria conta e solicita autorização. Consulte o cadastro correspondente e escolha Autorizar novo navegador ou Recusar pedido.',
    'Quando a substituição é aprovada, o navegador anterior perde o acesso na próxima conexão. Desconectado, pode usar apenas o período offline já autorizado.',
  ]],
  ['Buscar ou criar um exercício no montador', [
    'No dia desejado, abra Adicionar exercício e escolha Exercício da biblioteca ou Novo exercício.',
    'Digite parte do nome ou um sinônimo e toque em um resultado. A busca usa a mesma lista da Biblioteca de exercícios. A seleção reaproveita as instruções e a demonstração cadastradas.',
    'Para criar um exercício, informe o nome e acrescente instruções ou um GIF ou MP4. Salvar também na biblioteca vem marcado. Desmarque para usar apenas nesta ficha. Salve o rascunho para gravar.',
  ]],
  ['Consultar exercícios próprios', [
    'No menu administrativo, abra Biblioteca de exercícios e digite parte do nome. O contador inclui os exercícios salvos para reutilização.',
    'Use Adicionar exercício para cadastrar diretamente, ou Editar em um resultado para ajustar nome, instruções e GIF ou MP4. Em Editar, Retirar da biblioteca remove a opção das novas buscas e preserva as fichas que já a usavam.',
    'No montador, use Editar para substituir apenas aquele exercício. Escolha um exercício e use Aplicar ao cartão. Séries, repetições, descanso e posição são mantidos.',
  ]],
  ['Conferir a sincronização da ficha', [
    'Em Acessos de alunos, consulte o aluno e abra Sincronização da ficha.',
    'A ficha é preparada automaticamente no navegador autorizado. O primeiro acesso exige internet.',
    'As datas mostram comunicações confirmadas. Elas não indicam se o aparelho continua conectado ou se o navegador manteve a cópia.',
  ]],
  ['Criar exercícios e incluir GIF ou MP4', [
    'No cartão, abra o botão circular de play. Cada exercício pode ter uma demonstração.',
    'Adicione um GIF ou MP4 de até 10 MiB. No Bi-set, cada exercício tem seu próprio botão de play.',
    'Escolha um GIF ou MP4 do aparelho ou use Selecionar da biblioteca. Pesquise por nome ou grupo, visualize o resultado e toque em Usar. Guarde a alteração ao salvar. Fichas publicadas mantêm suas demonstrações. Edições novas usam uma mídia por exercício.',
    'Na ficha do aluno, um toque abre o GIF ou inicia o vídeo sem som. Se o navegador bloquear a reprodução automática, use o controle exibido.',
  ]],
  ['Montar, revisar e ativar um treino', [
    'Escolha o aluno, crie uma ficha e preencha título e objetivo.',
    'Alterne entre Seg e Dom. Marque os dias de descanso e preencha o grupo muscular nos dias de treino. Use Adicionar exercício para um bloco convencional ou Adicionar bi-set para dois exercícios consecutivos.',
    'Configure séries, repetições e descanso de cada exercício. Use 0 para sem descanso. Reordene os blocos com Mover acima ou Mover abaixo.',
    'Edite ou limpe as instruções no cartão. Marque Atualizar instruções na biblioteca só se quiser usar o texto novo nas próximas seleções desse exercício próprio.',
    'Use Visualizar como aluno, salve o rascunho e depois selecione Publicar ficha. A ficha ativa anterior fica arquivada. Para reaproveitá-la, selecione Duplicar como rascunho.',
  ]],
  ['Personalizar a marca', [
    'Na área administrativa, abra Painel de marca para ajustar nome, subtítulo e nome do treinador. Se quiser, envie um logotipo PNG.',
    'Alterne Claro e Escuro na prévia. Restaurar padrão recupera as cores originais dos dois temas. A prévia muda ao editar e a marca só é gravada ao salvar. Se o painel recusar o contraste, clareie ou escureça as cores indicadas.',
    'Confira o resultado em uma ficha de demonstração antes de disponibilizar alterações visuais.',
  ]],
];

export const normalize = value => value.normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().trim();

export function matchesExercise(exercise, tokens) {
  const search=normalize([exercise.name,...(exercise.synonyms ?? [])].join(' '));
  return tokens.every(token=>search.includes(token));
}

export function connectHelp() {
  const search=document.querySelector('#help-query');
  const topics=document.querySelector('#help-topics');
  const summary=document.querySelector('#help-summary');
  function render() {
    const tokens=normalize(search.value).split(/\s+/).filter(Boolean);
    const matches=tutorials.filter(([title,steps])=>{
      const content=normalize([title,...steps].join(' '));
      return tokens.every(token=>content.includes(token));
    });
    topics.replaceChildren(...matches.map(([title,steps])=>{
      const article=document.createElement('details');
      const heading=document.createElement('summary');
      heading.textContent=title;
      const list=document.createElement('ol');
      for(const step of steps){
        const item=document.createElement('li');
        item.textContent=step;
        list.append(item);
      }
      article.append(heading,list);
      return article;
    }));
    summary.textContent=matches.length?matches.length+' tutoriais':'Nenhum tutorial encontrado.';
  }
  render();
  search.addEventListener('input',render);
}
