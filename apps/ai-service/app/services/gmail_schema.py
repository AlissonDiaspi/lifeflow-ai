"""Keep provider grammars small; enforce complete constraints with Pydantic after generation."""
from pydantic import BaseModel

def provider_schema(model: type[BaseModel]) -> dict:
    ignored={"title","default","minLength","maxLength","minimum","maximum","additionalProperties"}
    def simplify(value):
        if isinstance(value,dict):
            result={key:({name:simplify(schema) for name,schema in item.items()}
                         if key in ("properties","$defs") else simplify(item))
                    for key,item in value.items() if key not in ignored}
            hints=[]
            for key,label in [("minLength","minimum characters"),("maxLength","maximum characters"),
                              ("minItems","minimum items"),("maxItems","maximum items"),
                              ("minimum","minimum value"),("maximum","maximum value")]:
                if key in value:
                    hints.append(f"{label}: {value[key]}")
            if value.get("format")=="date-time":
                hints.append("ISO 8601 datetime including UTC offset or Z; use null if uncertain")
            if hints:
                result["description"]=(result.get("description","")+" Constraints: "+"; ".join(hints)).strip()
            return result
        if isinstance(value,list):
            return [simplify(item) for item in value]
        return value
    return simplify(model.model_json_schema())

