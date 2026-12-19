# Como contribuir com o Posso Buscar

Regra do projeto (definida pelo Vitor): **cada atualização vai numa branch diferente**.

- `main` é a branch estável. Depois do commit inicial, nada é commitado direto nela.
- Para cada atualização, crie uma branch nova a partir da `main`, com nome descritivo:
  - `feat/<assunto>` para funcionalidade nova
  - `fix/<assunto>` para correção
  - `docs/<assunto>` para documentação
- Faça os commits daquela atualização só nessa branch e abra um Pull Request para a `main`.
- Depois do merge, a próxima atualização começa numa branch nova — nunca reaproveite a branch anterior.
