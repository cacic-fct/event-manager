import { isEnumType, isInputObjectType, isListType, isNonNullType, type GraphQLInputType } from 'graphql';

// Produce transport-valid values. Domain fixtures and eligibility are tested by the owning services.
export function graphqlTestInput(type: GraphQLInputType): unknown {
  if (isNonNullType(type)) return graphqlTestInput(type.ofType);
  if (isListType(type)) return [graphqlTestInput(type.ofType)];
  if (isEnumType(type)) return type.getValues()[0].name;
  if (isInputObjectType(type)) {
    return Object.fromEntries(
      Object.entries(type.getFields())
        .filter(([, field]) => isNonNullType(field.type) && field.defaultValue === undefined)
        .map(([name, field]) => [name, graphqlTestInput(field.type)]),
    );
  }
  switch (type.name) {
    case 'Boolean':
      return true;
    case 'Int':
    case 'Float':
    case 'Timestamp':
      return 1;
    case 'Date':
    case 'DateTime':
      return new Date().toISOString();
    case 'JSON':
    case 'JSONObject':
    case 'JSONString':
      return {};
    case 'ID':
    case 'String':
      return 'operation-fixture';
    default:
      throw new Error(`Missing fixture for scalar ${type.name}`);
  }
}
