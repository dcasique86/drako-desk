use chrono::{Duration, NaiveDate};

use crate::error::AppError;

pub fn validate_title(title: &str) -> Result<String, AppError> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err(AppError::invalid(
            "El título de la tarea no puede estar vacío.",
        ));
    }
    if trimmed.chars().count() > 500 {
        return Err(AppError::invalid(
            "El título es demasiado largo (máximo 500 caracteres).",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_notes(notes: Option<String>) -> Result<Option<String>, AppError> {
    let Some(notes) = notes else {
        return Ok(None);
    };
    let trimmed = notes.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > 2000 {
        return Err(AppError::invalid(
            "Las notas son demasiado largas (máximo 2000 caracteres).",
        ));
    }
    Ok(Some(trimmed.to_string()))
}

pub fn validate_day(day: Option<String>) -> Result<Option<String>, AppError> {
    match day {
        None => Ok(None),
        Some(value) if value.trim().is_empty() => Ok(None),
        Some(value) => {
            NaiveDate::parse_from_str(value.trim(), "%Y-%m-%d")
                .map_err(|_| AppError::invalid("La fecha debe tener el formato AAAA-MM-DD."))?;
            Ok(Some(value.trim().to_string()))
        }
    }
}

pub fn validate_time(time: Option<String>) -> Result<Option<String>, AppError> {
    match time {
        None => Ok(None),
        Some(value) if value.trim().is_empty() => Ok(None),
        Some(value) => {
            chrono::NaiveTime::parse_from_str(value.trim(), "%H:%M")
                .map_err(|_| AppError::invalid("La hora debe tener el formato HH:MM."))?;
            Ok(Some(value.trim().to_string()))
        }
    }
}

pub fn validate_due(
    day: Option<String>,
    time: Option<String>,
) -> Result<(Option<String>, Option<String>), AppError> {
    let day = validate_day(day)?;
    let time = validate_time(time)?;
    if time.is_some() && day.is_none() {
        return Err(AppError::invalid(
            "Una hora sin fecha no es válida. Indica también el día.",
        ));
    }
    Ok((day, time))
}

/// Fechas propuestas por la IA: además del formato, se limita el rango
/// para no aceptar interpretaciones absurdas.
pub fn validate_ai_due(
    day: Option<String>,
    time: Option<String>,
    today: NaiveDate,
) -> Result<(Option<String>, Option<String>), AppError> {
    let (day, time) = validate_due(day, time)?;
    if let Some(value) = &day {
        let parsed = NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .map_err(|_| AppError::invalid("La fecha propuesta no es válida."))?;
        let min = today - Duration::days(30);
        let max = today + Duration::days(365 * 5);
        if parsed < min || parsed > max {
            return Err(AppError::invalid(
                "La fecha propuesta queda fuera de un rango razonable.",
            ));
        }
    }
    Ok((day, time))
}

pub fn normalize_memory_kind(value: Option<&str>) -> Option<&'static str> {
    match value.map(|kind| kind.trim().to_lowercase()).as_deref() {
        Some("preference") | Some("preferencia") => Some("preference"),
        Some("fact") | Some("dato") | Some("permanente") => Some("fact"),
        Some("temporary") | Some("temporal") | Some("recuerdo") => Some("temporary"),
        Some("") | None => Some("fact"),
        _ => None,
    }
}

pub fn validate_memory_content(content: &str) -> Result<String, AppError> {
    let trimmed = content.trim();
    if trimmed.chars().count() < 3 {
        return Err(AppError::invalid(
            "La memoria es demasiado corta (mínimo 3 caracteres).",
        ));
    }
    if trimmed.chars().count() > 500 {
        return Err(AppError::invalid(
            "La memoria es demasiado larga (máximo 500 caracteres).",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_memory_expiry(
    kind: &str,
    expires_at: Option<String>,
    today: NaiveDate,
) -> Result<Option<String>, AppError> {
    if kind != "temporary" {
        return Ok(None);
    }

    let value = expires_at
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            AppError::invalid("Un recuerdo temporal necesita una fecha de caducidad.")
        })?;

    let parsed = NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| AppError::invalid("La caducidad debe tener el formato AAAA-MM-DD."))?;
    if parsed < today {
        return Err(AppError::invalid(
            "La caducidad no puede estar en el pasado.",
        ));
    }
    if parsed > today + Duration::days(365) {
        return Err(AppError::invalid(
            "La caducidad no puede superar un año.",
        ));
    }
    Ok(Some(parsed.format("%Y-%m-%d").to_string()))
}

pub fn memory_expired(kind: &str, expires_at: Option<&str>, today: NaiveDate) -> bool {
    if kind != "temporary" {
        return false;
    }
    let Some(value) = expires_at else {
        return false;
    };
    match NaiveDate::parse_from_str(value, "%Y-%m-%d") {
        Ok(parsed) => parsed < today,
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(value: &str) -> NaiveDate {
        NaiveDate::parse_from_str(value, "%Y-%m-%d").expect("fecha válida")
    }

    #[test]
    fn valida_fecha_y_hora() {
        assert_eq!(
            validate_due(Some("2026-11-07".to_string()), Some("09:30".to_string()))
                .expect("fecha y hora válidas"),
            (Some("2026-11-07".to_string()), Some("09:30".to_string()))
        );
        assert!(validate_due(Some("2026-02-30".to_string()), None).is_err());
        assert!(validate_due(None, Some("09:30".to_string())).is_err());
        assert!(validate_due(None, Some("25:90".to_string())).is_err());
    }

    #[test]
    fn rechaza_fechas_de_ia_fuera_de_rango() {
        let today = day("2026-11-06");
        assert!(validate_ai_due(Some("2026-12-01".to_string()), None, today).is_ok());
        assert!(validate_ai_due(Some("2020-01-01".to_string()), None, today).is_err());
        assert!(validate_ai_due(Some("2035-01-01".to_string()), None, today).is_err());
    }

    #[test]
    fn normaliza_tipos_de_memoria() {
        assert_eq!(normalize_memory_kind(Some("preference")), Some("preference"));
        assert_eq!(normalize_memory_kind(Some("temporal")), Some("temporary"));
        assert_eq!(normalize_memory_kind(None), Some("fact"));
        assert_eq!(normalize_memory_kind(Some("otro")), None);
    }

    #[test]
    fn exige_caducidad_en_temporales() {
        let today = day("2026-11-06");
        assert!(validate_memory_expiry("temporary", None, today).is_err());
        assert!(validate_memory_expiry(
            "temporary",
            Some("2026-11-01".to_string()),
            today
        )
        .is_err());
        assert_eq!(
            validate_memory_expiry("temporary", Some("2026-11-20".to_string()), today)
                .expect("caducidad válida"),
            Some("2026-11-20".to_string())
        );
        assert_eq!(
            validate_memory_expiry("fact", Some("2026-11-20".to_string()), today)
                .expect("los permanentes no caducan"),
            None
        );
    }
}
